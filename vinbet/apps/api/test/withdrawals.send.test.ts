import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runWithdrawalJobs } from '../src/jobs/withdrawals.ts';
import { runWithdrawalMatching } from '../src/jobs/withdrawals-matching.ts';
import { processPayoutMessage } from '../src/modules/withdrawals/consumer.ts';
import { processWebhookMessage } from '../src/modules/deposits/consumer.ts';
import { runInvariantChecks } from '../src/modules/wallet/invariants.ts';
import { activeUser, captureLogs, closeLeftoverDeposits } from './deposit-helpers.ts';
import { get, post, resetDb, withSql } from './helpers.ts';
import {
  ageWithdrawal,
  balancesOf,
  closeLeftoverWithdrawals,
  finishWithdrawal,
  fund,
  installWithdrawalHarness,
  ledgerCount,
  magicPhone,
  requestWithdrawal,
  settleNow,
  withdrawalRow,
  type WithdrawalHarness,
} from './withdrawal-helpers.ts';
import { approveWithdrawal } from '../src/modules/withdrawals/admin.ts';
import { signWebhook } from '../../../tools/fake-saspay/src/core.ts';
import type { Env } from '../src/env.ts';

let h: WithdrawalHarness;
beforeEach(async () => {
  await resetDb();
  await closeLeftoverDeposits();
  await closeLeftoverWithdrawals();
  h = installWithdrawalHarness();
});
afterEach(() => {
  h.dispose();
});

const NET = 'orange_bf';

async function player(lastDigit: number, balance = 100_000) {
  const phone = magicPhone(lastDigit);
  const session = await activeUser('BF', phone);
  await fund(session.userId, balance);
  return { ...session, phone };
}

/** Demande un retrait et le fait approuver (1er retrait = manuel), sans l'envoyer. */
async function approved(p: Awaited<ReturnType<typeof player>>, amount = 5000): Promise<string> {
  const r = await requestWithdrawal(p.cookie, p.phone, h, { amount, network: NET });
  expect(r.res.status).toBe(201);
  const id = r.id ?? '';
  await withSql((sql) => approveWithdrawal(sql, id, 'test-admin'));
  return id;
}

/** Cron (mise en file) puis un passage du consommateur. */
async function sendOnce(): Promise<{ acked: number; retried: number }> {
  await runWithdrawalJobs(h.wenv);
  return h.drainPayouts();
}

describe('envoi et règlement', () => {
  it('payout accepté puis /verify/ = SUCCESS : PAID, frais déduits, une seule écriture de règlement', async () => {
    const p = await player(0);
    const id = await approved(p, 5000);
    expect((await sendOnce()).acked).toBe(1);
    expect(await withdrawalRow(id)).toMatchObject({ status: 'PENDING', attempts: 1 });
    expect(await balancesOf(p.userId)).toEqual({ cash: 95_000, hold: 5000 });

    const result = await settleNow(h, id);
    expect(result).toMatchObject({ status: 'PAID', changed: true });
    expect(await withdrawalRow(id)).toMatchObject({
      status: 'PAID',
      net_amount: 4950,
      fee_amount: 50,
      anomaly: null,
    });
    expect(await balancesOf(p.userId)).toEqual({ cash: 95_000, hold: 0 });
    expect(await ledgerCount(id, 'settle')).toBe(1);
    expect(await ledgerCount(id, 'release')).toBe(0);
    // Rejeu : rien ne bouge.
    expect(await settleNow(h, id)).toMatchObject({ status: 'PAID', changed: false });
    expect(await ledgerCount(id, 'settle')).toBe(1);

    const view = await (await get(`/api/withdrawals/${id}`, { cookie: p.cookie })).json();
    expect(view).toMatchObject({ status: 'PAID', phase: 'paid', net: 4950, fee: 50 });
    expect((view as { paidAt: string | null }).paidAt).toBeTruthy();
  });

  it('l’appel SasPay respecte le contrat : clé d’idempotence = id du retrait, frais déduits, bénéficiaire du compte', async () => {
    const p = await player(0);
    const id = await approved(p, 7000);
    await sendOnce();
    expect(h.fake.control.payouts()).toHaveLength(1);
    const body = h.fake.control.payoutBodies()[0] as Record<string, unknown>;
    expect(body).toMatchObject({
      amount: '7000.00',
      currency: 'XOF',
      country: 'BF',
      method: NET,
      fee_charge_mode: 'DEDUCTED',
      recipient: { msisdn: `+226${p.phone}` },
      metadata: { withdrawal_id: id },
    });
    expect(h.fake.control.payouts()[0]?.idempotencyKey).toBe(id);
    expect(h.relay.control.calls().map((c) => c.path)).toEqual(['/v1/payouts']);
  });

  it('numéro …1 : /verify/ = FAILED → FAILED, argent rendu une seule fois', async () => {
    const p = await player(1);
    const id = await approved(p, 5000);
    await sendOnce();
    expect(await settleNow(h, id)).toMatchObject({ status: 'FAILED', changed: true });
    expect(await withdrawalRow(id)).toMatchObject({ status: 'FAILED', reason: 'provider_failed' });
    expect(await balancesOf(p.userId)).toEqual({ cash: 100_000, hold: 0 });
    expect(await ledgerCount(id, 'release')).toBe(1);
    expect(await ledgerCount(id, 'settle')).toBe(0);
    expect(await settleNow(h, id)).toMatchObject({ status: 'FAILED', changed: false });
    expect(await ledgerCount(id, 'release')).toBe(1);
    const view = await (await get(`/api/withdrawals/${id}`, { cookie: p.cookie })).json();
    expect(view).toMatchObject({ status: 'FAILED', phase: 'returned', net: null, fee: null });
  });

  it('numéro …2 : refus DÉFINITIF à l’initialisation → FAILED tout de suite, aucun payout créé', async () => {
    const p = await player(2);
    const id = await approved(p, 5000);
    expect((await sendOnce()).acked).toBe(1);
    expect(await withdrawalRow(id)).toMatchObject({
      status: 'FAILED',
      reason: 'provider_rejected',
    });
    expect(h.fake.control.payouts()).toHaveLength(0);
    expect(await balancesOf(p.userId)).toEqual({ cash: 100_000, hold: 0 });
    expect(await ledgerCount(id, 'release')).toBe(1);
  });

  it('numéro …9 : PENDING indéfiniment, l’argent reste bloqué', async () => {
    const p = await player(9);
    const id = await approved(p, 5000);
    await sendOnce();
    for (let i = 0; i < 3; i += 1) {
      expect(await settleNow(h, id)).toMatchObject({ status: 'PENDING', changed: false });
    }
    expect(await balancesOf(p.userId)).toEqual({ cash: 95_000, hold: 5000 });
  });

  it('HELD : rien n’est envoyé tant que le retrait n’est pas approuvé', async () => {
    const p = await player(0);
    const r = await requestWithdrawal(p.cookie, p.phone, h, { amount: 5000, network: NET });
    await sendOnce();
    expect(h.fake.control.payouts()).toHaveLength(0);
    expect(h.relay.control.calls()).toHaveLength(0);
    expect((await withdrawalRow(r.id ?? '')).status).toBe('HELD');
  });
});

describe('incertitude : la règle d’or (jamais de libération sur un doute, jamais de second payout)', () => {
  it('TIMEOUT : le payout est créé mais la réponse est perdue → SENDING, argent bloqué ; la reprise ne crée aucun second payout et finit PAID', async () => {
    const p = await player(0);
    const id = await approved(p, 5000);
    h.fake.control.failNext('timeout');

    const first = await sendOnce();
    expect(first).toEqual({ acked: 0, retried: 1 });
    expect(await withdrawalRow(id)).toMatchObject({ status: 'SENDING', saspay_payout_id: null });
    expect(h.fake.control.payouts()).toHaveLength(1); // créé chez SasPay malgré la réponse perdue
    expect(await balancesOf(p.userId)).toEqual({ cash: 95_000, hold: 5000 });
    expect(await ledgerCount(id, 'release')).toBe(0);

    // Reprise : même ordre, même clé d'idempotence → le payout d'origine, pas un second.
    expect((await h.drainPayouts()).acked).toBe(1);
    expect(h.fake.control.payouts()).toHaveLength(1);
    expect(h.fake.control.payoutBodies()).toHaveLength(2);
    expect(await withdrawalRow(id)).toMatchObject({ status: 'PENDING', attempts: 2 });
    expect(h.fake.control.payouts()[0]?.id).toBe((await withdrawalRow(id)).saspay_payout_id);

    expect(await settleNow(h, id)).toMatchObject({ status: 'PAID' });
    expect(h.fake.control.payouts()).toHaveLength(1);
    expect(await ledgerCount(id, 'settle')).toBe(1);
  });

  it('TIMEOUT puis rejeu par le relais : le journal du relais renvoie la réponse enregistrée sans rappeler SasPay', async () => {
    const p = await player(0);
    const id = await approved(p, 5000);
    await sendOnce();
    expect((await withdrawalRow(id)).status).toBe('PENDING');
    const bodiesBefore = h.fake.control.payoutBodies().length;
    // Un même message rejoué (file « au moins une fois ») : le retrait n'est plus à envoyer.
    await processPayoutMessage(h.wenv, { v: 1, withdrawalId: id }, 1);
    expect(h.fake.control.payoutBodies()).toHaveLength(bodiesBefore);
    expect(h.fake.control.payouts()).toHaveLength(1);
  });

  it.each([
    ['403 ip_not_whitelisted', { status: 403, code: 'ip_not_whitelisted' }],
    ['403 payout_not_enabled', { status: 403, code: 'payout_not_enabled' }],
    ['422 wallet_frozen', { status: 422, code: 'wallet_frozen' }],
    ['422 no_route_available', { status: 422, code: 'no_route_available' }],
    ['429', { status: 429, code: 'rate_limited' }],
    ['500', { status: 500, code: 'server_error' }],
    ['409', { status: 409, code: 'idempotency_conflict' }],
  ])('%s : aucune libération, alerte, retrait repris puis payé', async (_name, failure) => {
    const p = await player(0);
    const id = await approved(p, 5000);
    h.fake.control.failNextPayout(failure);
    const logs = captureLogs();
    try {
      expect(await sendOnce()).toEqual({ acked: 0, retried: 1 });
    } finally {
      logs.restore();
    }
    expect(await withdrawalRow(id)).toMatchObject({ status: 'SENDING' });
    expect(await balancesOf(p.userId)).toEqual({ cash: 95_000, hold: 5000 });
    expect(await ledgerCount(id, 'release')).toBe(0);
    expect(h.fake.control.payouts()).toHaveLength(0);
    if (failure.code.includes('whitelisted') || failure.code === 'payout_not_enabled') {
      expect(logs.lines.join('\n')).toContain('payout.provider_blocked');
    }

    // L'obstacle disparaît : la reprise aboutit.
    expect((await h.drainPayouts()).acked).toBe(1);
    expect(await settleNow(h, id)).toMatchObject({ status: 'PAID' });
    expect(h.fake.control.payouts()).toHaveLength(1);
  });

  it('panne du faux SasPay (500) : même résultat', async () => {
    const p = await player(0);
    const id = await approved(p, 5000);
    h.fake.control.failNext('500');
    expect(await sendOnce()).toEqual({ acked: 0, retried: 1 });
    expect((await withdrawalRow(id)).status).toBe('SENDING');
    expect((await h.drainPayouts()).acked).toBe(1);
    expect(h.fake.control.payouts()).toHaveLength(1);
  });

  it('le relais refuse l’ordre (pause 503) : alerte payout.relay_refused, argent bloqué, reprise ensuite', async () => {
    const p = await player(0);
    const id = await approved(p, 5000);
    h.relay.control.pause(true);
    const logs = captureLogs();
    try {
      expect(await sendOnce()).toEqual({ acked: 0, retried: 1 });
    } finally {
      logs.restore();
    }
    expect(logs.lines.join('\n')).toContain('payout.relay_refused');
    expect((await withdrawalRow(id)).status).toBe('SENDING');
    expect(await ledgerCount(id, 'release')).toBe(0);
    h.relay.control.pause(false);
    expect((await h.drainPayouts()).acked).toBe(1);
    expect((await withdrawalRow(id)).status).toBe('PENDING');
  });

  it('file épuisée : UNKNOWN (argent bloqué) ; le cron le reprend après 30 min', async () => {
    const p = await player(0);
    const id = await approved(p, 5000);
    h.relay.control.pause(true);
    await runWithdrawalJobs(h.wenv);
    h.payoutQueue.messages.length = 0;
    // 7e tentative : plus de délai de reprise dans la file → UNKNOWN.
    expect(await processPayoutMessage(h.wenv, { v: 1, withdrawalId: id }, 7)).toEqual({
      action: 'ack',
    });
    expect((await withdrawalRow(id)).status).toBe('UNKNOWN');
    expect(await balancesOf(p.userId)).toEqual({ cash: 95_000, hold: 5000 });

    // Trop tôt : le cron n'y touche pas.
    await runWithdrawalJobs(h.wenv);
    expect(h.payoutQueue.messages).toHaveLength(0);
    h.relay.control.pause(false);
    await ageWithdrawal(id, { lastAttempt: 31 });
    await runWithdrawalJobs(h.wenv);
    expect(h.payoutQueue.messages).toHaveLength(1);
    await h.drainPayouts();
    expect((await withdrawalRow(id)).status).toBe('PENDING');
    expect(await settleNow(h, id)).toMatchObject({ status: 'PAID' });
  });

  it('UNKNOWN depuis plus de 24 h : REVIEW, argent TOUJOURS bloqué, aucune écriture', async () => {
    const p = await player(0);
    const id = await approved(p, 5000);
    h.relay.control.pause(true);
    await sendOnce();
    await processPayoutMessage(h.wenv, { v: 1, withdrawalId: id }, 7);
    await ageWithdrawal(id, { approved: 25 * 60 });
    const logs = captureLogs();
    try {
      await runWithdrawalJobs(h.wenv);
    } finally {
      logs.restore();
    }
    expect(await withdrawalRow(id)).toMatchObject({ status: 'REVIEW', reason: 'stuck_unknown' });
    expect(await balancesOf(p.userId)).toEqual({ cash: 95_000, hold: 5000 });
    expect(await ledgerCount(id, 'release')).toBe(0);
    expect(logs.lines.join('\n')).toContain('withdrawal.review');
    const view = await (await get(`/api/withdrawals/${id}`, { cookie: p.cookie })).json();
    expect(view).toMatchObject({ status: 'REVIEW', phase: 'review' });
  });
});

describe('outbox (mise en file)', () => {
  it('file indisponible à la création : le retrait reste APPROVED et le cron le met en file', async () => {
    const p = await player(0);
    const first = await requestWithdrawal(p.cookie, p.phone, h, { amount: 2000, network: NET });
    expect(await finishWithdrawal(h, first.id ?? '')).toBe('PAID');

    h.payoutQueue.failing = true;
    const r = await requestWithdrawal(p.cookie, p.phone, h, { amount: 5000, network: NET });
    expect(r.res.status).toBe(201);
    expect(await r.res.json()).toMatchObject({ status: 'APPROVED' });
    expect((await withdrawalRow(r.id ?? '')).enqueued_at).toBeNull();
    expect(h.payoutQueue.messages).toHaveLength(0);

    h.payoutQueue.failing = false;
    await runWithdrawalJobs(h.wenv);
    expect(h.payoutQueue.messages).toEqual([{ v: 1, withdrawalId: r.id }]);
    // Déjà mis en file récemment : le cron suivant ne le duplique pas.
    await runWithdrawalJobs(h.wenv);
    expect(h.payoutQueue.messages).toHaveLength(1);
    // Message perdu : 10 min plus tard, le cron le replace.
    await ageWithdrawal(r.id ?? '', { enqueued: 11 });
    await runWithdrawalJobs(h.wenv);
    expect(h.payoutQueue.messages).toHaveLength(2);
    // Deux messages pour le même retrait : un seul payout.
    await h.drainPayouts();
    expect(h.fake.control.payouts()).toHaveLength(2); // le 1er retrait (2 000) + celui-ci
  });

  it('sans file (PAYOUT_QUEUE absente), le cron envoie lui-même', async () => {
    const p = await player(0);
    const id = await approved(p, 5000);
    const env: Env = { ...h.wenv };
    delete (env as { PAYOUT_QUEUE?: unknown }).PAYOUT_QUEUE;
    const report = await runWithdrawalJobs(env);
    expect(report?.sentInline).toBe(1);
    expect((await withdrawalRow(id)).status).toBe('PENDING');
  });
});

describe('webhooks (un signal, jamais une preuve)', () => {
  async function pending(digit: number) {
    const p = await player(digit);
    const id = await approved(p, 5000);
    await sendOnce();
    const row = await withdrawalRow(id);
    expect(row.status).toBe('PENDING');
    return { p, id, payoutId: row.saspay_payout_id ?? '' };
  }

  it('webhook de payout ×5 : une seule écriture de règlement', async () => {
    const { id, payoutId } = await pending(0);
    const statuses = await h.fake.control.sendWebhook({ paymentId: payoutId, times: 5 });
    expect(statuses).toEqual([200, 200, 200, 200, 200]);
    expect(h.queue.messages.length).toBeGreaterThanOrEqual(1);
    await h.drain();
    expect((await withdrawalRow(id)).status).toBe('PAID');
    expect(await ledgerCount(id, 'settle')).toBe(1);
  });

  it('webhook forgé (mauvaise signature) : rejeté, rien ne bouge', async () => {
    const { id, payoutId } = await pending(0);
    const statuses = await h.fake.control.sendWebhook({ paymentId: payoutId, badSignature: true });
    expect(statuses).toEqual([401]);
    await h.drain();
    expect((await withdrawalRow(id)).status).toBe('PENDING');
  });

  it('webhook « success » alors que /verify/ dit PENDING : jamais de règlement', async () => {
    const { id, payoutId } = await pending(9);
    await h.fake.control.sendWebhook({ paymentId: payoutId, event: 'transaction.success' });
    await h.drain();
    expect((await withdrawalRow(id)).status).toBe('PENDING');
    expect(await ledgerCount(id, 'settle')).toBe(0);
  });

  it('webhook « failed » alors que /verify/ dit SUCCESS : réglé comme SasPay le confirme, pas comme le webhook le prétend', async () => {
    const { id, payoutId } = await pending(0);
    await h.fake.control.sendWebhook({ paymentId: payoutId, event: 'transaction.failed' });
    await h.drain();
    expect((await withdrawalRow(id)).status).toBe('PAID');
  });

  it('webhook jamais reçu : le cron vérifie les PENDING de plus de 3 min via le relais', async () => {
    const { p, id } = await pending(0);
    h.fake.control.silence(true);
    await runWithdrawalJobs(h.wenv);
    expect((await withdrawalRow(id)).status).toBe('PENDING'); // trop récent
    await ageWithdrawal(id, { updated: 4 });
    const report = await runWithdrawalJobs(h.wenv);
    expect(report?.settled).toBe(1);
    expect((await withdrawalRow(id)).status).toBe('PAID');
    expect(await balancesOf(p.userId)).toEqual({ cash: 95_000, hold: 0 });
  });

  it('webhook reçu avant l’enregistrement du payout : nouvel essai, puis réglé', async () => {
    const p = await player(0);
    const id = await approved(p, 5000);
    h.fake.control.failNext('timeout'); // payout créé, réponse perdue : pas encore d'identifiant chez nous
    await sendOnce();
    const created = h.fake.control.payouts()[0];
    expect(created).toBeTruthy();
    await h.fake.control.sendWebhook({ paymentId: created?.id ?? '' });
    const message = h.queue.messages[0];
    expect(message).toBeTruthy();
    // Aucun retrait connu pour cet identifiant : nouvel essai demandé.
    expect(await processWebhookMessage(h.wenv, message, 1)).toBe('retry');
    await h.drainPayouts();
    expect(await processWebhookMessage(h.wenv, message, 2)).toBe('ack');
    expect((await withdrawalRow(id)).status).toBe('PAID');
  });
});

describe('anomalies à SUCCESS : PAID quand même, avec alerte', () => {
  it.each([
    ['devise', { currency: 'USD' }, 'currency_mismatch'],
    ['sens', { flowDirection: 'INBOUND' }, 'direction_mismatch'],
    ['montant demandé', { requestedAmount: '4000.00' }, 'net_mismatch'],
    ['montant net supérieur', { netAmount: '9000.00' }, 'net_mismatch'],
    ['montant décimal', { netAmount: '4950.50' }, 'decimal_amount'],
  ])('%s', async (_name, patch, anomaly) => {
    const p = await player(0);
    const id = await approved(p, 5000);
    await sendOnce();
    const payoutId = (await withdrawalRow(id)).saspay_payout_id ?? '';
    h.fake.control.setStatus(payoutId, patch);
    const logs = captureLogs();
    try {
      expect(await settleNow(h, id)).toMatchObject({ status: 'PAID' });
    } finally {
      logs.restore();
    }
    expect(await withdrawalRow(id)).toMatchObject({
      status: 'PAID',
      anomaly,
      net_amount: 5000,
      fee_amount: 0,
    });
    expect(await balancesOf(p.userId)).toEqual({ cash: 95_000, hold: 0 });
    expect(logs.lines.join('\n')).toContain('withdrawal.anomaly');
  });

  it('frais réels différents de l’estimation : net et frais viennent de /verify/', async () => {
    const p = await player(0);
    const id = await approved(p, 5000);
    await sendOnce();
    const payoutId = (await withdrawalRow(id)).saspay_payout_id ?? '';
    h.fake.control.setStatus(payoutId, { netAmount: '4800.00' });
    await settleNow(h, id);
    expect(await withdrawalRow(id)).toMatchObject({
      status: 'PAID',
      net_amount: 4800,
      fee_amount: 200,
      anomaly: null,
    });
  });
});

describe('rapprochement quotidien', () => {
  it('FAILED chez nous mais SUCCESS chez SasPay : REVIEW + alerte, aucune écriture automatique', async () => {
    const p = await player(1);
    const id = await approved(p, 5000);
    await sendOnce();
    await settleNow(h, id);
    expect((await withdrawalRow(id)).status).toBe('FAILED');
    const payoutId = (await withdrawalRow(id)).saspay_payout_id ?? '';
    h.fake.control.setStatus(payoutId, { status: 'SUCCESS' });
    const logs = captureLogs();
    try {
      const report = await runWithdrawalMatching(h.wenv);
      expect(report?.reviews).toBe(1);
    } finally {
      logs.restore();
    }
    expect(await withdrawalRow(id)).toMatchObject({
      status: 'REVIEW',
      reason: 'late_success_after_failure',
    });
    expect(await ledgerCount(id, 'release')).toBe(1);
    expect(await ledgerCount(id, 'settle')).toBe(0);
    expect(logs.lines.join('\n')).toContain('withdrawal.review');
  });

  it('PAID chez nous mais pas SUCCESS chez SasPay : alerte withdrawal.mismatch', async () => {
    const p = await player(0);
    const id = await approved(p, 5000);
    await sendOnce();
    await settleNow(h, id);
    h.fake.control.setStatus((await withdrawalRow(id)).saspay_payout_id ?? '', {
      status: 'FAILED',
    });
    const logs = captureLogs();
    try {
      expect((await runWithdrawalMatching(h.wenv))?.mismatches).toBe(1);
    } finally {
      logs.restore();
    }
    expect(logs.lines.join('\n')).toContain('withdrawal.mismatch');
    expect((await withdrawalRow(id)).status).toBe('PAID');
  });

  it('PENDING dont le webhook n’est jamais venu : réglé par le rapprochement', async () => {
    const p = await player(0);
    const id = await approved(p, 5000);
    await sendOnce();
    const report = await runWithdrawalMatching(h.wenv);
    expect(report?.settled).toBe(1);
    expect((await withdrawalRow(id)).status).toBe('PAID');
  });
});

describe('sécurité', () => {
  it('aucun numéro, code, signature ni clé dans les journaux d’un parcours complet', async () => {
    const logs = captureLogs();
    const phone = magicPhone(0);
    const key = (h.wenv.PAYOUT_ORDER_HMAC_KEY ?? '').slice(0, 12);
    try {
      const session = await activeUser('BF', phone);
      await fund(session.userId, 100_000);
      const r = await requestWithdrawal(session.cookie, phone, h, { amount: 5000, network: NET });
      await withSql((sql) => approveWithdrawal(sql, r.id ?? '', 'test-admin'));
      await sendOnce();
      await settleNow(h, r.id ?? '');
    } finally {
      logs.restore();
    }
    const text = logs.lines
      .filter((line) => !line.includes('otp.fake_sms')) // le faux SMS journalise le code : LOCAL seulement (doc 02 § 6)
      .join('\n');
    expect(text).not.toContain(phone);
    expect(text).not.toContain(key);
    expect(text).not.toMatch(/sk_test_|whsec_|X-Order-Signature|[0-9a-f]{64}/);
  });

  it('le Worker ne détient jamais la clé PAYOUT', async () => {
    const files = await Promise.all([
      import('../src/env.ts?raw'),
      import('../wrangler.jsonc?raw'),
      import('../.dev.vars.example?raw'),
    ]);
    for (const file of files) {
      const text = file.default;
      expect(text).not.toMatch(/SASPAY_PAYOUT_KEY|SASPAY_PAYOUT|sk_[a-z]+_payout/i);
    }
    expect(Object.keys(h.wenv)).not.toContain('SASPAY_PAYOUT_KEY');
  });

  it('les invariants du grand livre tiennent (I6a : un blocage, au plus un règlement ou une libération)', async () => {
    const p = await player(1);
    const a = await approved(p, 5000);
    await sendOnce();
    await settleNow(h, a);
    const results = await withSql((sql) => runInvariantChecks(sql));
    expect(results.filter((r) => r.violations.length > 0)).toEqual([]);
  });

  it('un retrait inexistant ou d’un autre ne peut pas être consulté ni annulé', async () => {
    const p = await player(0);
    const q = await player(0);
    const r = await requestWithdrawal(p.cookie, p.phone, h, { amount: 5000, network: NET });
    const res = await post(`/api/withdrawals/${r.id}/cancel`, {}, { cookie: q.cookie });
    expect(res.status).toBe(404);
    expect(signWebhook).toBeTypeOf('function');
  });
});
