import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createLogger } from '../src/lib/logger.ts';
import { saspayClientFor } from '../src/modules/deposits/client.ts';
import { processWebhookMessage } from '../src/modules/deposits/consumer.ts';
import { settleDeposit } from '../src/modules/deposits/settle.ts';
import { runDepositReconcile } from '../src/jobs/deposits-reconcile.ts';
import { getSystemAccounts } from '../src/modules/wallet/accounts.ts';
import { signWebhook } from '../../../tools/fake-saspay/src/core.ts';
import { errorCode, get, post, call, resetDb, withSql } from './helpers.ts';
import {
  activeUser,
  ageDeposit,
  captureLogs,
  closeLeftoverDeposits,
  createDepositRequest,
  creditEntries,
  depositRow,
  installFake,
  payerPhone,
  type Harness,
} from './deposit-helpers.ts';
import { balanceOf, withLedgerSql } from './ledger-helpers.ts';
import type { Env } from '../src/env.ts';

let h: Harness;
beforeEach(async () => {
  await resetDb();
  await closeLeftoverDeposits();
  h = installFake();
});
afterEach(() => {
  h.dispose();
});

async function open(
  cookie: string,
  lastDigit: number,
  extra: {
    network?: string;
    amount?: number;
    country?: 'BF' | 'CI' | 'SN' | 'NE';
    otp?: string;
  } = {},
) {
  const res = await createDepositRequest(
    cookie,
    {
      amount: extra.amount ?? 5000,
      network: extra.network ?? 'moov_bf',
      phone: payerPhone(lastDigit, extra.country ?? 'BF'),
      ...(extra.otp === undefined ? {} : { otp: extra.otp }),
    },
    { harness: h },
  );
  expect(res.status).toBe(201);
  const dep = await res.json<{
    id: string;
    status: string;
    nextAction: string;
    redirectUrl: string | null;
  }>();
  const payment = h.fake.control.payments().find((p) => p.depositId === dep.id);
  return { ...dep, paymentId: payment?.id ?? '' };
}

async function pspClearingBalance(): Promise<number> {
  return withSql(async (sql) => balanceOf(sql, (await getSystemAccounts(sql)).psp_clearing));
}

describe.each(['flat', 'wrapped'] as const)(
  'dépôt réussi, enveloppe %s (critères 1 et 22)',
  (envelope) => {
    it('webhook → file → consommateur → CREDITED, une écriture, audit, solde', async () => {
      h.dispose();
      h = installFake({ envelope });
      const { cookie } = await activeUser();
      const clearingBefore = await pspClearingBalance();
      const dep = await open(cookie, 0);
      expect(dep.status).toBe('PENDING');

      expect(await h.fake.control.sendWebhook({ paymentId: dep.paymentId })).toEqual([200]);
      expect(h.queue.messages).toHaveLength(1);
      expect(await h.drain()).toBe(1);

      expect((await depositRow(dep.id)).status).toBe('CREDITED');
      expect(await creditEntries(dep.id)).toBe(1);
      expect(await pspClearingBalance()).toBe(clearingBefore - 5000);
      const wallet = await (await get('/api/wallet', { cookie })).json<{ available: number }>();
      expect(wallet.available).toBe(5000);
      const view = await (
        await get(`/api/deposits/${dep.id}`, { cookie })
      ).json<Record<string, unknown>>();
      expect(view).toMatchObject({ status: 'CREDITED', nextAction: 'none', debited: 5000, fee: 0 });
      const audit = await withSql(
        (sql) =>
          sql`SELECT count(*)::int AS n FROM audit_log WHERE action = 'deposit.credited' AND subject_id = ${dep.id}`,
      );
      expect(audit[0]?.n).toBe(1);
    });
  },
);

describe('webhook (critères 2, 3, 4)', () => {
  it('le même webhook ×5 : un seul crédit, une ligne webhook_events, une mise en file, 200 partout', async () => {
    const { cookie } = await activeUser();
    const dep = await open(cookie, 0);
    expect(await h.fake.control.sendWebhook({ paymentId: dep.paymentId, times: 5 })).toEqual([
      200, 200, 200, 200, 200,
    ]);
    expect(h.queue.messages).toHaveLength(1);
    const rows = await withSql(
      (sql) => sql`SELECT attempts FROM webhook_events WHERE saspay_payment_id = ${dep.paymentId}`,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.attempts).toBe(5);
    await h.drain();
    expect(await creditEntries(dep.id)).toBe(1);
    expect((await get('/api/wallet', { cookie })).status).toBe(200);
  });

  it.each([
    ['mauvaise signature', { badSignature: true }],
    ['horodatage à +301 s', { timestampOffsetSec: 301 }],
    ['horodatage à −301 s', { timestampOffsetSec: -301 }],
  ])('%s : 401, rien en base ni en file', async (_label, options) => {
    const { cookie } = await activeUser();
    const dep = await open(cookie, 0);
    expect(await h.fake.control.sendWebhook({ paymentId: dep.paymentId, ...options })).toEqual([
      401,
    ]);
    expect(h.queue.messages).toHaveLength(0);
    const rows = await withSql(
      (sql) => sql`SELECT 1 FROM webhook_events WHERE saspay_payment_id = ${dep.paymentId}`,
    );
    expect(rows).toHaveLength(0);
    expect((await depositRow(dep.id)).status).toBe('PENDING');
  });

  it('à 299 s d’écart (passé ou futur) la requête passe', async () => {
    const { cookie } = await activeUser();
    const a = await open(cookie, 9);
    const b = await open(cookie, 9);
    expect(
      await h.fake.control.sendWebhook({ paymentId: a.paymentId, timestampOffsetSec: 299 }),
    ).toEqual([200]);
    expect(
      await h.fake.control.sendWebhook({ paymentId: b.paymentId, timestampOffsetSec: -299 }),
    ).toEqual([200]);
    expect(h.queue.messages).toHaveLength(2);
  });

  it('en-têtes manquants ou mal formés : 401 ; la signature n’apparaît dans aucun log', async () => {
    const capture = captureLogs();
    try {
      const body = JSON.stringify({
        event: 'transaction.success',
        data: { id: crypto.randomUUID() },
      });
      const ts = Math.floor(Date.now() / 1000);
      const secret = h.env.SASPAY_WEBHOOK_SECRET ?? '';
      const good = await signWebhook(secret, ts, body);
      const send = (headers: Record<string, string>) =>
        call(
          '/api/webhooks/saspay',
          { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body },
          {
            LOG_LEVEL: 'debug',
            WEBHOOK_QUEUE: h.queue as unknown as NonNullable<Env['WEBHOOK_QUEUE']>,
          },
        );
      const forged = 'a'.repeat(64);
      expect((await send({})).status).toBe(401);
      expect((await send({ 'X-Webhook-Signature': good })).status).toBe(401);
      expect((await send({ 'X-Webhook-Timestamp': String(ts) })).status).toBe(401);
      expect(
        (await send({ 'X-Webhook-Signature': 'zz', 'X-Webhook-Timestamp': String(ts) })).status,
      ).toBe(401);
      expect(
        (await send({ 'X-Webhook-Signature': forged, 'X-Webhook-Timestamp': String(ts) })).status,
      ).toBe(401);
      // Un horodatage correct mais une signature calculée sur un AUTRE corps : refusée.
      const other = await signWebhook(secret, ts, `${body} `);
      expect(
        (await send({ 'X-Webhook-Signature': other, 'X-Webhook-Timestamp': String(ts) })).status,
      ).toBe(401);
      // Contrôle positif : la bonne signature passe.
      expect(
        (await send({ 'X-Webhook-Signature': good, 'X-Webhook-Timestamp': String(ts) })).status,
      ).toBe(200);
      const joined = capture.lines.join('\n');
      expect(joined).toContain('webhook.rejected');
      for (const secretish of [forged, good, other, secret])
        expect(joined).not.toContain(secretish);
    } finally {
      capture.restore();
    }
  });

  it('l’ancien secret reste accepté pendant la rotation', async () => {
    const body = JSON.stringify({ event: 'webhook.test', data: {} });
    const ts = Math.floor(Date.now() / 1000);
    const signature = await signWebhook(h.env.SASPAY_WEBHOOK_SECRET_PREVIOUS ?? '', ts, body);
    const res = await call('/api/webhooks/saspay', {
      method: 'POST',
      headers: { 'X-Webhook-Signature': signature, 'X-Webhook-Timestamp': String(ts) },
      body,
    });
    expect(res.status).toBe(200);
    const unknown = await signWebhook('autre-secret', ts, body);
    const refused = await call('/api/webhooks/saspay', {
      method: 'POST',
      headers: { 'X-Webhook-Signature': unknown, 'X-Webhook-Timestamp': String(ts) },
      body,
    });
    expect(refused.status).toBe(401);
  });

  it('webhook.test et événements hors transaction.* : 200 sans rien mettre en file', async () => {
    const { cookie } = await activeUser();
    const dep = await open(cookie, 0);
    expect(
      await h.fake.control.sendWebhook({ paymentId: dep.paymentId, event: 'settlement.completed' }),
    ).toEqual([200]);
    expect(
      await h.fake.control.sendWebhook({ paymentId: dep.paymentId, event: 'webhook.test' }),
    ).toEqual([200]);
    expect(h.queue.messages).toHaveLength(0);
  });

  it('corps de plus de 16 Ko : 413', async () => {
    const res = await call('/api/webhooks/saspay', { method: 'POST', body: 'x'.repeat(17 * 1024) });
    expect(res.status).toBe(413);
  });

  it('échec de mise en file : 500, la réservation est rendue, la relivraison réussit', async () => {
    const { cookie } = await activeUser();
    const dep = await open(cookie, 0);
    h.queue.failing = true;
    expect(await h.fake.control.sendWebhook({ paymentId: dep.paymentId })).toEqual([500]);
    h.queue.failing = false;
    expect(await h.fake.control.sendWebhook({ paymentId: dep.paymentId })).toEqual([200]);
    expect(h.queue.messages).toHaveLength(1);
    await h.drain();
    expect(await creditEntries(dep.id)).toBe(1);
  });

  it('webhook « succès » pour un paiement que /verify/ donne PENDING ou FAILED : aucun crédit', async () => {
    const { cookie } = await activeUser();
    const pending = await open(cookie, 9);
    const failed = await open(cookie, 1);
    await h.fake.control.sendWebhook({
      paymentId: pending.paymentId,
      event: 'transaction.success',
    });
    await h.fake.control.sendWebhook({ paymentId: failed.paymentId, event: 'transaction.success' });
    await h.drain();
    expect((await depositRow(pending.id)).status).toBe('PENDING');
    expect((await depositRow(failed.id)).status).toBe('FAILED');
    expect(await creditEntries(pending.id)).toBe(0);
    expect(await creditEntries(failed.id)).toBe(0);
  });

  it('paiement inconnu : nouvel essai, puis acquittement au 5e essai (unknown_payment)', async () => {
    const stranger = crypto.randomUUID();
    expect(
      await h.fake.control.sendWebhook({ paymentId: stranger, event: 'transaction.success' }),
    ).toEqual([200]);
    const message = h.queue.messages.shift();
    expect(message).toBeDefined();
    if (message === undefined) return;
    expect(await processWebhookMessage(h.env, message, 1)).toBe('retry');
    expect(await processWebhookMessage(h.env, message, 5)).toBe('ack');
    const rows = await withSql(
      (sql) => sql`SELECT outcome FROM webhook_events WHERE saspay_payment_id = ${stranger}`,
    );
    expect(rows[0]?.outcome).toBe('unknown_payment');
  });
});

describe('échecs, attente, expiration (critères 5 et 6)', () => {
  it('webhook jamais reçu : le cron des 5 minutes crédite par /verify/', async () => {
    const { cookie } = await activeUser();
    h.fake.control.silence(true);
    const dep = await open(cookie, 0);
    expect(h.queue.messages).toHaveLength(0);
    // Moins de 3 minutes : pas encore revérifié.
    await runDepositReconcile(h.env);
    expect((await depositRow(dep.id)).status).toBe('PENDING');
    await ageDeposit(dep.id, 4 * 60);
    const report = await runDepositReconcile(h.env);
    expect(report?.changed).toBeGreaterThanOrEqual(1);
    expect((await depositRow(dep.id)).status).toBe('CREDITED');
    expect(await creditEntries(dep.id)).toBe(1);
  });

  it.each([1, 2])('numéro …%i : FAILED, aucun crédit', async (digit) => {
    const { cookie } = await activeUser();
    const dep = await open(cookie, digit);
    await h.fake.control.sendWebhook({ paymentId: dep.paymentId });
    await h.drain();
    const row = await depositRow(dep.id);
    expect(row).toMatchObject({ status: 'FAILED', reason: 'provider_failed' });
    expect(await creditEntries(dep.id)).toBe(0);
    const view = await (
      await get(`/api/deposits/${dep.id}`, { cookie })
    ).json<{ failureCode: string }>();
    expect(view.failureCode).toBe('provider_failed');
  });

  it('…9 : PENDING, puis EXPIRED après le TTL sans crédit ; un SUCCESS tardif (≤ 7 jours) crédite', async () => {
    const { cookie } = await activeUser();
    const dep = await open(cookie, 9);
    expect((await post(`/api/deposits/${dep.id}/refresh`, {}, { cookie })).status).toBe(200);
    expect((await depositRow(dep.id)).status).toBe('PENDING');

    await withSql(
      (sql) =>
        sql`UPDATE deposits SET expires_at = now() - interval '1 minute', last_verified_at = NULL WHERE id = ${dep.id}`,
    );
    await runDepositReconcile(h.env);
    expect((await depositRow(dep.id)).status).toBe('EXPIRED');
    expect(await creditEntries(dep.id)).toBe(0);

    // L'opérateur confirme finalement le paiement : le cron revérifie les EXPIRED de moins de 24 h.
    h.fake.control.setStatus(dep.paymentId, { status: 'SUCCESS' });
    await withSql((sql) => sql`UPDATE deposits SET last_verified_at = NULL WHERE id = ${dep.id}`);
    await runDepositReconcile(h.env);
    expect((await depositRow(dep.id)).status).toBe('CREDITED');
    expect(await creditEntries(dep.id)).toBe(1);
  });

  it('POST /refresh : au plus un appel SasPay par 5 s', async () => {
    const { cookie } = await activeUser();
    const dep = await open(cookie, 9);
    await post(`/api/deposits/${dep.id}/refresh`, {}, { cookie });
    const first = await withSql(
      (sql) => sql`SELECT last_verified_at FROM deposits WHERE id = ${dep.id}`,
    );
    // Le paiement réussit chez SasPay, mais la 2e demande est bridée : toujours PENDING.
    h.fake.control.setStatus(dep.paymentId, { status: 'SUCCESS' });
    const second = await post(`/api/deposits/${dep.id}/refresh`, {}, { cookie });
    expect((await second.json<{ status: string }>()).status).toBe('PENDING');
    const again = await withSql(
      (sql) => sql`SELECT last_verified_at FROM deposits WHERE id = ${dep.id}`,
    );
    expect(again[0]?.last_verified_at).toEqual(first[0]?.last_verified_at);
  });
});

describe('concurrence (critère 7)', () => {
  it('10 settleDeposit simultanés : un seul crédit', async () => {
    const { cookie } = await activeUser();
    const dep = await open(cookie, 0);
    const log = createLogger('error');
    await withLedgerSql(async (sql) => {
      const deps = { sql, env: h.env, log, client: saspayClientFor(h.env, log) };
      const results = await Promise.all(
        Array.from({ length: 10 }, () => settleDeposit(deps, dep.id, { force: true })),
      );
      expect(results.filter((r) => r.changed)).toHaveLength(1);
    });
    expect(await creditEntries(dep.id)).toBe(1);
    expect((await depositRow(dep.id)).status).toBe('CREDITED');
    const wallet = await (await get('/api/wallet', { cookie })).json<{ available: number }>();
    expect(wallet.available).toBe(5000);
  });
});

describe('contrôles avant crédit (critère 8)', () => {
  it.each([
    ['net ≠ montant', { netAmount: '4000.00' }, 'net_mismatch'],
    ['devise ≠ XOF', { currency: 'EUR' }, 'currency_mismatch'],
    ['montant décimal', { requestedAmount: '5000.50' }, 'decimal_amount'],
    ['montant demandé différent', { requestedAmount: '6000.00' }, 'amount_mismatch'],
    ['flux sortant', { flowDirection: 'OUTBOUND' }, 'direction_mismatch'],
  ])('%s : REVIEW, aucun crédit', async (_label, patch, reason) => {
    const { cookie } = await activeUser();
    const dep = await open(cookie, 0);
    h.fake.control.setStatus(dep.paymentId, { status: 'SUCCESS', ...patch });
    await h.fake.control.sendWebhook({ paymentId: dep.paymentId });
    await h.drain();
    expect(await depositRow(dep.id)).toMatchObject({ status: 'REVIEW', reason });
    expect(await creditEntries(dep.id)).toBe(0);
    const wallet = await (await get('/api/wallet', { cookie })).json<{ available: number }>();
    expect(wallet.available).toBe(0);
  });

  it('frais ajoutés (débité > montant) : on crédite le montant demandé, les frais sont notés', async () => {
    const { cookie } = await activeUser();
    const dep = await open(cookie, 0);
    h.fake.control.setStatus(dep.paymentId, { status: 'SUCCESS', debitedAmount: '5150.00' });
    await h.fake.control.sendWebhook({ paymentId: dep.paymentId });
    await h.drain();
    const view = await (
      await get(`/api/deposits/${dep.id}`, { cookie })
    ).json<Record<string, unknown>>();
    expect(view).toMatchObject({ status: 'CREDITED', debited: 5150, fee: 150 });
    const wallet = await (await get('/api/wallet', { cookie })).json<{ available: number }>();
    expect(wallet.available).toBe(5000);
  });
});

describe('OTP (critères 10 et 11)', () => {
  it('orange_bf sans otp : 422 prepayment_otp_required, aucun appel SasPay ; avec otp : transmis mais jamais conservé', async () => {
    const { cookie } = await activeUser('BF');
    const phone = payerPhone(0);
    const missing = await createDepositRequest(cookie, {
      amount: 5000,
      network: 'orange_bf',
      phone,
    });
    expect(missing.status).toBe(422);
    expect(await errorCode(missing)).toBe('prepayment_otp_required');
    expect(h.fake.control.softpayBodies()).toHaveLength(0);

    const capture = captureLogs();
    try {
      const ok = await post(
        '/api/deposits',
        { amount: 5000, network: 'orange_bf', phone, otp: '482913' },
        {
          cookie,
          headers: { 'Idempotency-Key': crypto.randomUUID() },
          overrides: { LOG_LEVEL: 'debug' },
        },
      );
      expect(ok.status).toBe(201);
      expect(JSON.stringify(await ok.json<unknown>())).not.toContain('482913');
    } finally {
      capture.restore();
    }
    expect((h.fake.control.softpayBodies()[0] as { otp: string }).otp).toBe('482913');
    const dump = await withSql(async (sql) => {
      const deposits = await sql<{ t: string }[]>`SELECT row_to_json(d)::text AS t FROM deposits d`;
      const audit = await sql<{ t: string }[]>`SELECT metadata::text AS t FROM audit_log`;
      return [...deposits, ...audit].map((r) => r.t).join('\n');
    });
    expect(dump).not.toContain('482913');
    expect(capture.lines.join('\n')).not.toContain('482913');
  });

  it('otp envoyé à un réseau qui n’en veut pas : 400', async () => {
    const { cookie } = await activeUser('BF');
    const res = await createDepositRequest(cookie, {
      amount: 5000,
      network: 'moov_bf',
      phone: payerPhone(0),
      otp: '123456',
    });
    expect(res.status).toBe(400);
  });

  it('wizall_sn : confirm_otp ; 3 mauvais codes puis otp_attempts_exceeded', async () => {
    const { cookie } = await activeUser('SN');
    const dep = await open(cookie, 0, { network: 'wizall_sn', country: 'SN' });
    expect(dep.nextAction).toBe('confirm_otp');
    for (let i = 0; i < 3; i += 1) {
      const res = await post(`/api/deposits/${dep.id}/confirm-otp`, { otp: '000000' }, { cookie });
      expect(res.status).toBe(422);
      expect(await errorCode(res)).toBe('otp_confirmation_failed');
    }
    const fourth = await post(`/api/deposits/${dep.id}/confirm-otp`, { otp: '123456' }, { cookie });
    expect(fourth.status).toBe(409);
    expect(await errorCode(fourth)).toBe('otp_attempts_exceeded');
    expect(await creditEntries(dep.id)).toBe(0);
  });

  it('wizall_sn : le bon code ne crédite pas lui-même, /verify/ décide (…0 crédite, …9 attend)', async () => {
    const { cookie } = await activeUser('SN');
    const ok = await open(cookie, 0, { network: 'wizall_sn', country: 'SN' });
    const res = await post(`/api/deposits/${ok.id}/confirm-otp`, { otp: '123456' }, { cookie });
    expect(res.status).toBe(200);
    expect((await res.json<{ status: string }>()).status).toBe('CREDITED');

    const waiting = await open(cookie, 9, { network: 'wizall_sn', country: 'SN' });
    const res2 = await post(
      `/api/deposits/${waiting.id}/confirm-otp`,
      { otp: '123456' },
      { cookie },
    );
    expect(res2.status).toBe(200);
    expect(await res2.json<unknown>()).toMatchObject({ status: 'PENDING', nextAction: 'wait' });
    expect(await creditEntries(waiting.id)).toBe(0);
    // Une fois confirmé, plus aucun code n'est attendu.
    const again = await post(
      `/api/deposits/${waiting.id}/confirm-otp`,
      { otp: '123456' },
      { cookie },
    );
    expect(again.status).toBe(409);
    expect(await errorCode(again)).toBe('otp_not_applicable');
  });

  it('réseau sans OTP après push : otp_not_applicable', async () => {
    const { cookie } = await activeUser('BF');
    const dep = await open(cookie, 9);
    const res = await post(`/api/deposits/${dep.id}/confirm-otp`, { otp: '123456' }, { cookie });
    expect(res.status).toBe(409);
    expect(await errorCode(res)).toBe('otp_not_applicable');
  });
});

describe('redirection (critère 12)', () => {
  it('wave_ci : nextAction redirect avec l’URL, puis paiement sur la page factice → crédit', async () => {
    const { cookie } = await activeUser('CI');
    const dep = await open(cookie, 0, { network: 'wave_ci', country: 'CI' });
    expect(dep.nextAction).toBe('redirect');
    expect(dep.redirectUrl).toBe(`http://localhost:8788/pay/${dep.paymentId}`);

    // Tant que le joueur n'a pas payé, SasPay reste en attente.
    await h.fake.control.sendWebhook({ paymentId: dep.paymentId });
    await h.drain();
    expect((await depositRow(dep.id)).status).toBe('PENDING');

    const page = await h.fake.handle(new Request(dep.redirectUrl ?? ''));
    expect(page.status).toBe(200);
    const paid = await h.fake.handle(
      new Request(`${dep.redirectUrl ?? ''}/complete`, {
        method: 'POST',
        body: 'outcome=pay',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
      }),
    );
    expect(paid.status).toBe(303);
    expect(paid.headers.get('location')).toBe(`http://localhost:5173/caisse/depot/${dep.id}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
    await h.drain();
    expect((await depositRow(dep.id)).status).toBe('CREDITED');
  });

  it.each(['http://evil.example', 'javascript:alert(1)//'])(
    'URL de redirection non sûre (%s) : refusée',
    async (publicBaseUrl) => {
      h.dispose();
      h = installFake({ publicBaseUrl });
      const { cookie } = await activeUser('CI');
      const res = await createDepositRequest(cookie, {
        amount: 5000,
        network: 'wave_ci',
        phone: payerPhone(0, 'CI'),
      });
      expect(res.status).toBe(503);
      expect(await errorCode(res)).toBe('deposit_provider_unavailable');
      const rows = await withSql(
        (sql) => sql`SELECT status, redirect_url FROM deposits ORDER BY created_at DESC LIMIT 1`,
      );
      expect(rows[0]).toMatchObject({ status: 'FAILED', redirect_url: null });
    },
  );
});

describe('pannes à la création (critère 13)', () => {
  it('une 5xx puis succès : un seul rejeu immédiat, dépôt PENDING', async () => {
    const { cookie } = await activeUser();
    await get('/api/deposit/options', { cookie }); // réchauffe le cache : la panne vise bien le softpay
    h.fake.control.failNext('500', 1);
    const res = await createDepositRequest(cookie, {
      amount: 5000,
      network: 'moov_bf',
      phone: payerPhone(9),
    });
    expect(res.status).toBe(201);
    expect((await res.json<{ status: string }>()).status).toBe('PENDING');
    expect(h.fake.control.payments()).toHaveLength(1);
  });

  it('deux 5xx : 503 deposit_provider_unavailable, dépôt FAILED initiation_failed', async () => {
    const { cookie } = await activeUser();
    await get('/api/deposit/options', { cookie });
    h.fake.control.failNext('500', 2);
    const res = await createDepositRequest(cookie, {
      amount: 5000,
      network: 'moov_bf',
      phone: payerPhone(9),
    });
    expect(res.status).toBe(503);
    expect(await errorCode(res)).toBe('deposit_provider_unavailable');
    const rows = await withSql(
      (sql) => sql`SELECT status, reason FROM deposits ORDER BY created_at DESC LIMIT 1`,
    );
    expect(rows[0]).toMatchObject({ status: 'FAILED', reason: 'initiation_failed' });
  });

  it('délai dépassé : INITIATING, puis le cron rejoue avec la MÊME clé : un seul paiement chez SasPay', async () => {
    h.dispose();
    h = installFake({ writeTimeoutMs: 200 });
    const { cookie } = await activeUser();
    h.fake.control.failNext('timeout');
    const res = await createDepositRequest(cookie, {
      amount: 5000,
      network: 'moov_bf',
      phone: payerPhone(9),
    });
    expect(res.status).toBe(201);
    const dep = await res.json<{ id: string; status: string; nextAction: string }>();
    expect(dep).toMatchObject({ status: 'PENDING', nextAction: 'wait' });
    expect((await depositRow(dep.id)).status).toBe('INITIATING');
    expect(h.fake.control.payments()).toHaveLength(1);

    await runDepositReconcile(h.env); // moins de 2 min : on attend
    expect((await depositRow(dep.id)).status).toBe('INITIATING');
    await ageDeposit(dep.id, 3 * 60);
    await runDepositReconcile(h.env);
    const row = await depositRow(dep.id);
    expect(row.status).toBe('PENDING');
    expect(row.saspay_payment_id).toBe(h.fake.control.payments()[0]?.id);
    expect(h.fake.control.payments()).toHaveLength(1);
  });

  it('INITIATING depuis plus de 10 min, ou réseau à OTP de pré-paiement : FAILED initiation_timeout', async () => {
    h.dispose();
    h = installFake({ writeTimeoutMs: 200 });
    const { cookie } = await activeUser();
    h.fake.control.failNext('timeout', 2);
    const slow = await (
      await createDepositRequest(cookie, { amount: 5000, network: 'moov_bf', phone: payerPhone(9) })
    ).json<{ id: string }>();
    const orange = await (
      await createDepositRequest(cookie, {
        amount: 5000,
        network: 'orange_bf',
        phone: payerPhone(9),
        otp: '482913',
      })
    ).json<{ id: string }>();
    await ageDeposit(slow.id, 11 * 60);
    await ageDeposit(orange.id, 3 * 60);
    await runDepositReconcile(h.env);
    expect(await depositRow(slow.id)).toMatchObject({
      status: 'FAILED',
      reason: 'initiation_timeout',
    });
    expect(await depositRow(orange.id)).toMatchObject({
      status: 'FAILED',
      reason: 'initiation_timeout',
    });
  });
});

describe('garde de la table et invariants (critères 19 et 20)', () => {
  it('les UPDATE/DELETE/TRUNCATE illégaux sont refusés par la base', async () => {
    const { cookie } = await activeUser();
    const dep = await open(cookie, 0);
    await h.fake.control.sendWebhook({ paymentId: dep.paymentId });
    await h.drain();
    const attempt = (fn: (sql: Parameters<Parameters<typeof withSql>[0]>[0]) => Promise<unknown>) =>
      withSql((sql) => fn(sql));
    await expect(
      attempt((sql) => sql`UPDATE deposits SET status = 'PENDING' WHERE id = ${dep.id}`),
    ).rejects.toThrow();
    await expect(
      attempt((sql) => sql`UPDATE deposits SET amount = 9999 WHERE id = ${dep.id}`),
    ).rejects.toThrow();
    await expect(
      attempt(
        (sql) =>
          sql`UPDATE deposits SET reason = 'provider_failed', status = 'FAILED' WHERE id = ${dep.id}`,
      ),
    ).rejects.toThrow();
    await expect(
      attempt((sql) => sql`DELETE FROM deposits WHERE id = ${dep.id}`),
    ).rejects.toThrow();
    await expect(attempt((sql) => sql`TRUNCATE deposits`)).rejects.toThrow();
    expect((await depositRow(dep.id)).status).toBe('CREDITED');
  });

  it('chaque dépôt CREDITED a exactement une écriture ; Σ crédits = Σ lignes de dépôt ; invariants du grand livre sains', async () => {
    const { cookie } = await activeUser();
    const dep = await open(cookie, 0, { amount: 12_000 });
    await h.fake.control.sendWebhook({ paymentId: dep.paymentId, times: 3 });
    await h.drain();
    const { runInvariantChecks } = await import('../src/modules/wallet/invariants.ts');
    const checks = await withSql((sql) => runInvariantChecks(sql));
    expect(checks.flatMap((c) => c.violations)).toEqual([]);
    const rows = await withSql(
      (sql) => sql`
        SELECT (SELECT coalesce(sum(amount), 0) FROM deposits WHERE status = 'CREDITED')::bigint AS credited,
               (SELECT count(*) FROM deposits d WHERE d.status = 'CREDITED'
                   AND (SELECT count(*) FROM ledger_entries e WHERE e.idempotency_key = 'deposit:' || d.id || ':credit') <> 1)::int AS broken,
               (SELECT coalesce(sum(p.amount), 0) FROM ledger_postings p
                  JOIN ledger_entries e ON e.id = p.entry_id
                  JOIN ledger_accounts a ON a.id = p.account_id
                  JOIN deposits d ON e.idempotency_key = 'deposit:' || d.id || ':credit'
                 WHERE a.kind = 'user_cash')::bigint AS posted`,
    );
    expect(Number(rows[0]?.broken)).toBe(0);
    expect(Number(rows[0]?.posted)).toBe(Number(rows[0]?.credited));
  });
});
