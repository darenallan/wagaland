import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as v from 'valibot';
import { Withdrawal, WithdrawalOptions } from '@vinbet/shared/schemas';
import {
  approveWithdrawal,
  rejectWithdrawal,
  WithdrawalStateError,
} from '../src/modules/withdrawals/admin.ts';
import { getSystemAccounts, getUserAccounts } from '../src/modules/wallet/accounts.ts';
import { betStakeEntry } from '../src/modules/wallet/operations.ts';
import { postEntry } from '../src/modules/wallet/post-entry.ts';
import { withLedgerSql } from './ledger-helpers.ts';
import { activeUser, closeLeftoverDeposits } from './deposit-helpers.ts';
import { errorCode, errorDetails, get, post, resetDb, withSql } from './helpers.ts';
import {
  balancesOf,
  closeLeftoverWithdrawals,
  createWithdrawalRequest,
  finishWithdrawal,
  fund,
  installWithdrawalHarness,
  ledgerCount,
  magicPhone,
  requestWithdrawal,
  startWithdrawalCode,
  withdrawalRow,
  type WithdrawalHarness,
} from './withdrawal-helpers.ts';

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

async function player(balance = 10_000, lastDigit = 0) {
  const phone = magicPhone(lastDigit);
  const session = await activeUser('BF', phone);
  if (balance > 0) await fund(session.userId, balance);
  return { ...session, phone };
}

const NET = 'orange_bf';

describe('GET /api/withdrawal/options', () => {
  it('réseaux du pays, plage, solde, numéro masqué, estimation des frais', async () => {
    const p = await player(12_500);
    const res = await get('/api/withdrawal/options', { cookie: p.cookie });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toContain('no-store');
    expect(res.headers.get('x-request-id')).toBeTruthy();
    const body = v.parse(WithdrawalOptions, await res.json());
    expect(body).toMatchObject({
      country: 'BF',
      currency: 'XOF',
      min: 2000,
      max: 500_000,
      available: 12_500,
      paused: false,
    });
    expect(body.beneficiaryMasked).toMatch(/^\+226/);
    expect(body.beneficiaryMasked).not.toContain(p.phone);
    expect(body.networks.map((n) => n.code).sort()).toEqual(['moov_bf', 'orange_bf']);
    expect(body.networks[0]?.feeEstimate).toEqual({ percent: 1, min: 0, cap: null });
  });

  it('interrupteur d’urgence : paused = true', async () => {
    const p = await player();
    const res = await get('/api/withdrawal/options', {
      cookie: p.cookie,
      overrides: { WITHDRAWALS_PAUSED: 'true' },
    });
    expect((await res.json<{ paused: boolean }>()).paused).toBe(true);
  });

  it('exige une session active', async () => {
    expect((await get('/api/withdrawal/options')).status).toBe(401);
  });
});

describe('POST /api/withdrawals/otp', () => {
  it('envoie le code AU NUMÉRO DU COMPTE, lié au montant, sans bénéficiaire accepté', async () => {
    const p = await player();
    const s = await startWithdrawalCode(
      p.cookie,
      p.phone,
      { amount: 5000, network: NET },
      { harness: h },
    );
    expect(s.res.status).toBe(200);
    expect(s.code).toMatch(/^[0-9]{6}$/);
    const rows = await withSql(
      (sql) =>
        sql<{ purpose: string; user_id: string; phone_e164: string }[]>`
        SELECT purpose, user_id, phone_e164 FROM otp_challenges WHERE id = ${s.challengeId}`,
    );
    expect(rows[0]).toMatchObject({
      purpose: 'withdrawal',
      user_id: p.userId,
      phone_e164: `+226${p.phone}`,
    });

    // Un bénéficiaire (ou tout champ inconnu) est refusé.
    const bad = await post(
      '/api/withdrawals/otp',
      { amount: 5000, network: NET, phone: '70000000' },
      { cookie: p.cookie },
    );
    expect(bad.status).toBe(400);
    expect(await errorCode(bad)).toBe('validation_failed');
  });

  it.each([
    ['montant sous le minimum', { amount: 1000, network: NET }, 'amount_out_of_range'],
    ['montant au-dessus du maximum', { amount: 600_000, network: NET }, 'amount_out_of_range'],
    ['réseau d’un autre pays', { amount: 5000, network: 'mtn_ci' }, 'network_unavailable'],
    ['réseau inconnu', { amount: 5000, network: 'nope' }, 'network_unavailable'],
    ['solde insuffisant', { amount: 20_000, network: NET }, 'insufficient_funds'],
  ])('%s : refus sans SMS', async (_name, body, code) => {
    const p = await player(10_000);
    const s = await startWithdrawalCode(p.cookie, p.phone, body, { harness: h });
    expect(s.res.status).toBeGreaterThanOrEqual(400);
    expect(await errorCode(s.res)).toBe(code);
    const n = await withSql(
      (sql) =>
        sql<
          { n: number }[]
        >`SELECT count(*)::int AS n FROM otp_challenges WHERE user_id = ${p.userId}`,
    );
    expect(n[0]?.n).toBe(0);
  });

  it('les délais progressifs sont comptés séparément de la connexion', async () => {
    const p = await player();
    // Le joueur vient de se connecter (défi « auth » récent) : le premier code de retrait part tout de suite.
    const first = await startWithdrawalCode(
      p.cookie,
      p.phone,
      { amount: 5000, network: NET },
      { age: false },
    );
    expect(first.res.status).toBe(200);
    // Un second envoi immédiat est refusé par le délai de RETRAIT.
    const second = await startWithdrawalCode(
      p.cookie,
      p.phone,
      { amount: 5000, network: NET },
      { age: false },
    );
    expect(second.res.status).toBe(429);
    expect(await errorCode(second.res)).toBe('otp_resend_too_soon');
  });

  it('un nouvel envoi remplace le code précédent', async () => {
    const p = await player();
    const a = await startWithdrawalCode(
      p.cookie,
      p.phone,
      { amount: 5000, network: NET },
      { harness: h },
    );
    const b = await startWithdrawalCode(
      p.cookie,
      p.phone,
      { amount: 5000, network: NET },
      { harness: h },
    );
    const old = await createWithdrawalRequest(
      p.cookie,
      { amount: 5000, network: NET, challengeId: a.challengeId, code: a.code },
      { harness: h },
    );
    expect(old.status).toBe(422);
    expect(await errorCode(old)).toBe('otp_invalid');
    const fresh = await createWithdrawalRequest(
      p.cookie,
      { amount: 5000, network: NET, challengeId: b.challengeId, code: b.code },
      { harness: h },
    );
    expect(fresh.status).toBe(201);
  });

  it('interrupteur d’urgence : 503 withdrawals_paused', async () => {
    const p = await player();
    const res = await post(
      '/api/withdrawals/otp',
      { amount: 5000, network: NET },
      { cookie: p.cookie, overrides: { WITHDRAWALS_PAUSED: 'true' } },
    );
    expect(res.status).toBe(503);
    expect(await errorCode(res)).toBe('withdrawals_paused');
  });
});

describe('POST /api/withdrawals — création', () => {
  it('bon code : retrait HELD (1er retrait), argent bloqué, une seule écriture de blocage', async () => {
    const p = await player(10_000);
    const { res, id } = await requestWithdrawal(p.cookie, p.phone, h, {
      amount: 5000,
      network: NET,
    });
    expect(res.status).toBe(201);
    expect(res.headers.get('cache-control')).toContain('no-store');
    const body = v.parse(Withdrawal, await res.json());
    expect(body).toMatchObject({
      status: 'HELD',
      phase: 'awaiting_approval',
      canCancel: true,
      amount: 5000,
      net: null,
      fee: null,
    });
    expect(JSON.stringify(body)).not.toContain(p.phone);
    expect(await balancesOf(p.userId)).toEqual({ cash: 5000, hold: 5000 });
    expect(await ledgerCount(id ?? '', 'hold')).toBe(1);
    expect(h.payoutQueue.messages).toHaveLength(0); // HELD : rien n'est envoyé
    const row = await withdrawalRow(id ?? '');
    expect(row.approval).toBeNull();
    // Le numéro du bénéficiaire est celui du compte, copié en base.
    const phone = await withSql(
      (sql) =>
        sql<
          { beneficiary_phone: string }[]
        >`SELECT beneficiary_phone FROM withdrawals WHERE id = ${id}`,
    );
    expect(phone[0]?.beneficiary_phone).toBe(`+226${p.phone}`);
  });

  it('code faux : 422 avec les essais restants, rien n’est créé, 5 essais verrouillent le défi', async () => {
    const p = await player(10_000);
    const s = await startWithdrawalCode(
      p.cookie,
      p.phone,
      { amount: 5000, network: NET },
      { harness: h },
    );
    const wrong = s.code === '000000' ? '111111' : '000000';
    for (let i = 1; i <= 4; i += 1) {
      const res = await createWithdrawalRequest(
        p.cookie,
        { amount: 5000, network: NET, challengeId: s.challengeId, code: wrong },
        { harness: h },
      );
      expect(res.status).toBe(422);
      expect(await errorCode(res)).toBe('otp_invalid');
      expect((await errorDetails(res))?.attemptsLeft).toBe(5 - i);
    }
    const fifth = await createWithdrawalRequest(
      p.cookie,
      { amount: 5000, network: NET, challengeId: s.challengeId, code: wrong },
      { harness: h },
    );
    expect(await errorCode(fifth)).toBe('otp_locked');
    // Même le bon code ne passe plus.
    const good = await createWithdrawalRequest(
      p.cookie,
      { amount: 5000, network: NET, challengeId: s.challengeId, code: s.code },
      { harness: h },
    );
    expect(await errorCode(good)).toBe('otp_locked');
    expect(await balancesOf(p.userId)).toEqual({ cash: 10_000, hold: 0 });
    const n = await withSql(
      (sql) =>
        sql<
          { n: number }[]
        >`SELECT count(*)::int AS n FROM withdrawals WHERE user_id = ${p.userId}`,
    );
    expect(n[0]?.n).toBe(0);
  });

  it('code obtenu pour un autre montant ou un autre réseau : refusé (un essai consommé)', async () => {
    const p = await player(20_000);
    const s = await startWithdrawalCode(
      p.cookie,
      p.phone,
      { amount: 5000, network: NET },
      { harness: h },
    );
    const otherAmount = await createWithdrawalRequest(
      p.cookie,
      { amount: 15_000, network: NET, challengeId: s.challengeId, code: s.code },
      { harness: h },
    );
    expect(await errorCode(otherAmount)).toBe('otp_invalid');
    const otherNetwork = await createWithdrawalRequest(
      p.cookie,
      { amount: 5000, network: 'moov_bf', challengeId: s.challengeId, code: s.code },
      { harness: h },
    );
    expect(await errorCode(otherNetwork)).toBe('otp_invalid');
    expect(await balancesOf(p.userId)).toEqual({ cash: 20_000, hold: 0 });
    // Le bon montant avec le bon code passe encore (3 essais restants).
    const ok = await createWithdrawalRequest(
      p.cookie,
      { amount: 5000, network: NET, challengeId: s.challengeId, code: s.code },
      { harness: h },
    );
    expect(ok.status).toBe(201);
  });

  it('code expiré : 422 otp_expired ; code déjà utilisé ou défi d’un autre joueur : otp_invalid', async () => {
    const p = await player(20_000);
    const q = await player(20_000);
    const s = await startWithdrawalCode(
      p.cookie,
      p.phone,
      { amount: 5000, network: NET },
      { harness: h },
    );
    // Le défi d'un autre joueur est inutilisable (indiscernable d'un code faux).
    const stolen = await createWithdrawalRequest(
      q.cookie,
      { amount: 5000, network: NET, challengeId: s.challengeId, code: s.code },
      { harness: h },
    );
    expect(await errorCode(stolen)).toBe('otp_invalid');

    await withSql(
      (sql) =>
        sql`UPDATE otp_challenges SET expires_at = now() - interval '1 second', created_at = now() - interval '10 minutes' WHERE id = ${s.challengeId}`,
    );
    const expired = await createWithdrawalRequest(
      p.cookie,
      { amount: 5000, network: NET, challengeId: s.challengeId, code: s.code },
      { harness: h },
    );
    expect(await errorCode(expired)).toBe('otp_expired');

    // Un code valable ne sert qu'une fois.
    const s2 = await startWithdrawalCode(
      p.cookie,
      p.phone,
      { amount: 5000, network: NET },
      { harness: h },
    );
    const first = await createWithdrawalRequest(
      p.cookie,
      { amount: 5000, network: NET, challengeId: s2.challengeId, code: s2.code },
      { harness: h },
    );
    expect(first.status).toBe(201);
    const reuse = await createWithdrawalRequest(
      p.cookie,
      { amount: 5000, network: NET, challengeId: s2.challengeId, code: s2.code },
      { harness: h },
    );
    expect(await errorCode(reuse)).toBe('otp_invalid');
  });

  it('même Idempotency-Key ×5 en parallèle : un seul retrait et un seul blocage ; autre corps : 409', async () => {
    const p = await player(10_000);
    const s = await startWithdrawalCode(
      p.cookie,
      p.phone,
      { amount: 5000, network: NET },
      { harness: h },
    );
    const key = crypto.randomUUID();
    const body = { amount: 5000, network: NET, challengeId: s.challengeId, code: s.code };
    const results = await Promise.all(
      Array.from({ length: 5 }, () => createWithdrawalRequest(p.cookie, body, { harness: h, key })),
    );
    const statuses = results.map((r) => r.status).sort();
    expect(statuses.filter((x) => x === 201)).toHaveLength(1);
    expect(statuses.filter((x) => x === 200)).toHaveLength(4);
    const ids = new Set(
      await Promise.all(results.map(async (r) => (await r.json<{ id: string }>()).id)),
    );
    expect(ids.size).toBe(1);
    expect(await balancesOf(p.userId)).toEqual({ cash: 5000, hold: 5000 });
    const [id] = [...ids];
    expect(await ledgerCount(id ?? '', 'hold')).toBe(1);

    const other = await createWithdrawalRequest(
      p.cookie,
      { ...body, amount: 6000 },
      { harness: h, key },
    );
    expect(other.status).toBe(409);
    expect(await errorCode(other)).toBe('idempotency_conflict');
  });

  it('solde insuffisant : 422 dès la demande de code, rien de bloqué', async () => {
    const p = await player(10_000);
    const first = await requestWithdrawal(p.cookie, p.phone, h, { amount: 6000, network: NET });
    expect(first.res.status).toBe(201);
    const second = await requestWithdrawal(p.cookie, p.phone, h, { amount: 6000, network: NET });
    expect(second.res.status).toBe(422);
    expect(await errorCode(second.res)).toBe('insufficient_funds');
    expect(await balancesOf(p.userId)).toEqual({ cash: 4000, hold: 6000 });
  });

  it('un même code utilisé par deux requêtes simultanées (clés différentes) : un seul retrait', async () => {
    const p = await player(30_000);
    const s = await startWithdrawalCode(
      p.cookie,
      p.phone,
      { amount: 6000, network: NET },
      { harness: h },
    );
    const body = { amount: 6000, network: NET, challengeId: s.challengeId, code: s.code };
    const results = await Promise.all(
      Array.from({ length: 4 }, () => createWithdrawalRequest(p.cookie, body, { harness: h })),
    );
    expect(results.map((r) => r.status).sort()).toEqual([201, 422, 422, 422]);
    expect(await balancesOf(p.userId)).toEqual({ cash: 24_000, hold: 6000 });
  });

  it('le solde disparaît entre la demande de code et la création : 422, aucun solde négatif', async () => {
    const p = await player(6000);
    const s = await startWithdrawalCode(
      p.cookie,
      p.phone,
      { amount: 6000, network: NET },
      { harness: h },
    );
    await withLedgerSql(async (sql) => {
      await sql.begin(async (tx) => {
        const ctx = {
          user: await getUserAccounts(tx, p.userId),
          system: await getSystemAccounts(tx),
        };
        await postEntry(tx, betStakeEntry(ctx, crypto.randomUUID(), 6000));
      });
    });
    const res = await createWithdrawalRequest(
      p.cookie,
      { amount: 6000, network: NET, challengeId: s.challengeId, code: s.code },
      { harness: h },
    );
    expect(res.status).toBe(422);
    expect(await errorCode(res)).toBe('insufficient_funds');
    expect(await balancesOf(p.userId)).toEqual({ cash: 0, hold: 0 });
    // Le code n'a pas été consommé par un refus de solde.
    const row = await withSql(
      (sql) =>
        sql<{ status: string }[]>`SELECT status FROM otp_challenges WHERE id = ${s.challengeId}`,
    );
    expect(row[0]?.status).toBe('PENDING');
  });

  it('au plus 2 retraits ouverts : le 3e est refusé sans effet', async () => {
    const p = await player(30_000);
    for (let i = 0; i < 2; i += 1) {
      const r = await requestWithdrawal(p.cookie, p.phone, h, { amount: 3000, network: NET });
      expect(r.res.status).toBe(201);
    }
    const third = await requestWithdrawal(p.cookie, p.phone, h, { amount: 3000, network: NET });
    expect(third.res.status).toBe(409);
    expect(await errorCode(third.res)).toBe('too_many_open_withdrawals');
    expect(await balancesOf(p.userId)).toEqual({ cash: 24_000, hold: 6000 });
  });

  it('plafond du jour (1 000 000) : refus sans effet', async () => {
    const p = await player(1_500_000);
    // Deux retraits ouverts de 500 000, puis on en referme un pour ne pas buter sur la limite des « ouverts ».
    const a = await requestWithdrawal(p.cookie, p.phone, h, { amount: 500_000, network: NET });
    const b = await requestWithdrawal(p.cookie, p.phone, h, { amount: 500_000, network: NET });
    expect([a.res.status, b.res.status]).toEqual([201, 201]);
    await withSql(
      (sql) =>
        sql`UPDATE withdrawals SET status = 'APPROVED', approval = 'auto', approved_at = now() WHERE id = ${a.id}`,
    );
    await withSql((sql) => sql`UPDATE withdrawals SET status = 'SENDING' WHERE id = ${a.id}`);
    await withSql(
      (sql) =>
        sql`UPDATE withdrawals SET status = 'PENDING', saspay_payout_id = gen_random_uuid() WHERE id = ${a.id}`,
    );
    await withSql(
      (sql) =>
        sql`UPDATE withdrawals SET status = 'PAID', final_entry_id = hold_entry_id, net_amount = amount, fee_amount = 0, finalized_at = now() WHERE id = ${a.id}`,
    );
    await withSql(
      (sql) =>
        sql`UPDATE withdrawals SET status = 'REJECTED', reason = 'manual_rejected', final_entry_id = hold_entry_id, finalized_at = now() WHERE id = ${b.id}`,
    );
    const third = await requestWithdrawal(p.cookie, p.phone, h, { amount: 500_000, network: NET });
    // 500 000 (PAID) + 500 000 (REJECTED, ne compte pas) + 500 000 = 1 000 000 : accepté ; le suivant dépasse.
    expect(third.res.status).toBe(201);
    const fourth = await requestWithdrawal(p.cookie, p.phone, h, { amount: 2000, network: NET });
    expect(fourth.res.status).toBe(422);
    expect(await errorCode(fourth.res)).toBe('amount_out_of_range');
    expect((await errorDetails(fourth.res))?.daily).toBe(true);
  });

  it('interrupteur d’urgence : 503 et rien n’est créé', async () => {
    const p = await player();
    const s = await startWithdrawalCode(
      p.cookie,
      p.phone,
      { amount: 5000, network: NET },
      { harness: h },
    );
    const res = await createWithdrawalRequest(
      p.cookie,
      { amount: 5000, network: NET, challengeId: s.challengeId, code: s.code },
      { harness: h, overrides: { WITHDRAWALS_PAUSED: 'true' } },
    );
    expect(res.status).toBe(503);
    expect(await errorCode(res)).toBe('withdrawals_paused');
    expect(await balancesOf(p.userId)).toEqual({ cash: 10_000, hold: 0 });
  });

  it('exige l’en-tête Idempotency-Key et refuse un bénéficiaire', async () => {
    const p = await player();
    const s = await startWithdrawalCode(
      p.cookie,
      p.phone,
      { amount: 5000, network: NET },
      { harness: h },
    );
    const noKey = await post(
      '/api/withdrawals',
      { amount: 5000, network: NET, challengeId: s.challengeId, code: s.code },
      { cookie: p.cookie },
    );
    expect(noKey.status).toBe(400);
    const withPhone = await createWithdrawalRequest(
      p.cookie,
      { amount: 5000, network: NET, challengeId: s.challengeId, code: s.code, phone: '70000000' },
      { harness: h },
    );
    expect(withPhone.status).toBe(400);
  });
});

describe('approbation (W-3)', () => {
  it('1er retrait : jamais d’auto-approbation, même petit', async () => {
    const p = await player(10_000);
    const r = await requestWithdrawal(p.cookie, p.phone, h, { amount: 2000, network: NET });
    expect((await r.res.json<{ status: string }>()).status).toBe('HELD');
    expect(h.payoutQueue.messages).toHaveLength(0);
  });

  it('après un retrait payé : auto ≤ 50 000 (mis en file), manuel au-delà, cumul 24 h plafonné à 100 000', async () => {
    const p = await player(400_000);
    const first = await requestWithdrawal(p.cookie, p.phone, h, { amount: 2000, network: NET });
    expect(await finishWithdrawal(h, first.id ?? '')).toBe('PAID');

    const small = await requestWithdrawal(p.cookie, p.phone, h, { amount: 50_000, network: NET });
    expect(await small.res.json()).toMatchObject({ status: 'APPROVED', phase: 'sending' });
    expect(h.payoutQueue.messages).toEqual([{ v: 1, withdrawalId: small.id }]);
    expect(await withdrawalRow(small.id ?? '')).toMatchObject({
      approval: 'auto',
      approved_by: null,
    });
    expect(await finishWithdrawal(h, small.id ?? '')).toBe('PAID');

    const big = await requestWithdrawal(p.cookie, p.phone, h, { amount: 50_001, network: NET });
    expect((await big.res.json<{ status: string }>()).status).toBe('HELD');
    await withSql((sql) => rejectWithdrawal(sql, big.id ?? '', 'amadou', 'trop gros'));

    // Déjà 50 000 auto-approuvés sur 24 h : 50 000 de plus tiennent (100 000), 2 000 de plus non.
    const second = await requestWithdrawal(p.cookie, p.phone, h, { amount: 50_000, network: NET });
    expect((await second.res.json<{ status: string }>()).status).toBe('APPROVED');
    expect(await finishWithdrawal(h, second.id ?? '')).toBe('PAID');
    const over = await requestWithdrawal(p.cookie, p.phone, h, { amount: 2000, network: NET });
    expect((await over.res.json<{ status: string }>()).status).toBe('HELD');
  });

  it('seuils lus dans les variables du Worker', async () => {
    const p = await player(100_000);
    const first = await requestWithdrawal(p.cookie, p.phone, h, { amount: 2000, network: NET });
    expect(await finishWithdrawal(h, first.id ?? '')).toBe('PAID');
    const s = await startWithdrawalCode(
      p.cookie,
      p.phone,
      { amount: 10_000, network: NET },
      { harness: h },
    );
    const res = await createWithdrawalRequest(
      p.cookie,
      { amount: 10_000, network: NET, challengeId: s.challengeId, code: s.code },
      { harness: h, overrides: { WITHDRAWAL_AUTO_APPROVE_MAX: '5000' } },
    );
    expect((await res.json<{ status: string }>()).status).toBe('HELD');
  });
});

describe('annulation (W-8)', () => {
  it('HELD : annulé, argent rendu ; rejeu idempotent ; autre joueur : 404', async () => {
    const p = await player(10_000);
    const q = await player(0, 1);
    const { id } = await requestWithdrawal(p.cookie, p.phone, h, { amount: 5000, network: NET });

    const foreign = await post(`/api/withdrawals/${id}/cancel`, {}, { cookie: q.cookie });
    expect(foreign.status).toBe(404);
    expect(await errorCode(foreign)).toBe('withdrawal_not_found');

    const res = await post(`/api/withdrawals/${id}/cancel`, {}, { cookie: p.cookie });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      status: 'CANCELLED',
      phase: 'returned',
      canCancel: false,
    });
    expect(await balancesOf(p.userId)).toEqual({ cash: 10_000, hold: 0 });
    expect(await ledgerCount(id ?? '', 'release')).toBe(1);

    const again = await post(`/api/withdrawals/${id}/cancel`, {}, { cookie: p.cookie });
    expect(again.status).toBe(200);
    expect(await ledgerCount(id ?? '', 'release')).toBe(1);
  });

  it('un retrait approuvé ne s’annule plus', async () => {
    const p = await player(10_000);
    const { id } = await requestWithdrawal(p.cookie, p.phone, h, { amount: 5000, network: NET });
    await withSql(async (sql) => {
      await approveWithdrawal(sql, id ?? '', 'amadou');
    });
    const res = await post(`/api/withdrawals/${id}/cancel`, {}, { cookie: p.cookie });
    expect(res.status).toBe(409);
    expect(await errorCode(res)).toBe('withdrawal_not_cancellable');
    expect(await balancesOf(p.userId)).toEqual({ cash: 5000, hold: 5000 });
  });
});

describe('lecture', () => {
  it('liste (20 derniers) et détail : propriétaire seulement, aucun champ interne', async () => {
    const p = await player(10_000);
    const q = await player(0, 1);
    const { id } = await requestWithdrawal(p.cookie, p.phone, h, { amount: 5000, network: NET });

    const list = await get('/api/withdrawals', { cookie: p.cookie });
    const body = await list.json<{ items: unknown[]; nextCursor: string | null }>();
    expect(body.items).toHaveLength(1);
    v.parse(v.array(Withdrawal), body.items);
    expect(JSON.stringify(body)).not.toMatch(/saspay|request_hash|reason|anomaly/);

    expect((await get(`/api/withdrawals/${id}`, { cookie: p.cookie })).status).toBe(200);
    for (const target of [id ?? '', 'pas-un-uuid', crypto.randomUUID()]) {
      const res = await get(`/api/withdrawals/${target}`, { cookie: q.cookie });
      expect(res.status).toBe(404);
      expect(await errorCode(res)).toBe('withdrawal_not_found');
    }
  });
});

describe('approbation et refus manuels (W-7)', () => {
  it('approve : HELD → APPROVED, audit avec le nom ; refuse un retrait qui n’est pas HELD', async () => {
    const p = await player(10_000);
    const { id } = await requestWithdrawal(p.cookie, p.phone, h, { amount: 5000, network: NET });
    await withSql(async (sql) => {
      await approveWithdrawal(sql, id ?? '', 'amadou');
      await expect(approveWithdrawal(sql, id ?? '', 'amadou')).rejects.toBeInstanceOf(
        WithdrawalStateError,
      );
      await expect(approveWithdrawal(sql, crypto.randomUUID(), 'amadou')).rejects.toBeInstanceOf(
        WithdrawalStateError,
      );
      await expect(approveWithdrawal(sql, id ?? '', 'x y; DROP')).rejects.toThrow();
    });
    const row = await withdrawalRow(id ?? '');
    expect(row).toMatchObject({ status: 'APPROVED', approval: 'manual', approved_by: 'amadou' });
    const audit = await withSql(
      (sql) =>
        sql<{ metadata: { by: string } }[]>`
        SELECT metadata FROM audit_log WHERE action = 'withdrawal.approved' AND subject_id = ${id}`,
    );
    expect(audit[0]?.metadata.by).toBe('amadou');
  });

  it('reject : HELD → REJECTED, argent rendu une seule fois, audit', async () => {
    const p = await player(10_000);
    const { id } = await requestWithdrawal(p.cookie, p.phone, h, { amount: 5000, network: NET });
    await withSql(async (sql) => {
      await rejectWithdrawal(sql, id ?? '', 'amadou', 'pièce illisible');
      await expect(rejectWithdrawal(sql, id ?? '', 'amadou', 'encore')).rejects.toBeInstanceOf(
        WithdrawalStateError,
      );
    });
    expect((await withdrawalRow(id ?? '')).status).toBe('REJECTED');
    expect(await balancesOf(p.userId)).toEqual({ cash: 10_000, hold: 0 });
    expect(await ledgerCount(id ?? '', 'release')).toBe(1);
    const detail = await get(`/api/withdrawals/${id}`, { cookie: p.cookie });
    expect(await detail.json()).toMatchObject({ status: 'REJECTED', phase: 'returned' });
  });
});
