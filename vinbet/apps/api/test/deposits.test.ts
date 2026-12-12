import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Deposit, DepositOptions } from '@vinbet/shared/schemas';
import * as v from 'valibot';
import { errorCode, get, post, resetDb, withSql } from './helpers.ts';
import {
  activeUser,
  closeLeftoverDeposits,
  createDepositRequest,
  depositRow,
  installFake,
  payerPhone,
  type Harness,
} from './deposit-helpers.ts';

let h: Harness;
beforeEach(async () => {
  await resetDb();
  await closeLeftoverDeposits();
  h = installFake();
});
afterEach(() => {
  h.dispose();
});

describe('GET /api/deposit/options (critère 15)', () => {
  it('Burkina : orange_bf (OTP avant paiement) et moov_bf', async () => {
    const { cookie } = await activeUser('BF');
    const res = await get('/api/deposit/options', { cookie });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = await res.json<unknown>();
    const parsed = v.parse(DepositOptions, body);
    expect(parsed.networks.map((n) => n.code).sort()).toEqual(['moov_bf', 'orange_bf']);
    expect(parsed.networks.find((n) => n.code === 'orange_bf')).toMatchObject({
      otp: 'before_payment',
      min: 2000,
      max: 1_000_000,
    });
    expect(parsed.degraded).toBe(false);
    expect(parsed.notice).toBeNull();
  });

  it('Niger : seulement Airtel Money et le message airtel_only (DF-07)', async () => {
    const { cookie } = await activeUser('NE');
    const body = v.parse(
      DepositOptions,
      await (await get('/api/deposit/options', { cookie })).json<unknown>(),
    );
    expect(body.networks.map((n) => n.code)).toEqual(['airtel_ne']);
    expect(body.notice).toBe('airtel_only');
  });

  it('SasPay injoignable : liste statique, degraded = true', async () => {
    const { cookie } = await activeUser('BF');
    h.fake.control.failNext('500', 4);
    const body = v.parse(
      DepositOptions,
      await (await get('/api/deposit/options', { cookie })).json<unknown>(),
    );
    expect(body.degraded).toBe(true);
    expect(body.checkoutFallback).toBe(true);
    expect(body.networks.map((n) => n.code).sort()).toEqual(['moov_bf', 'orange_bf']);
  });

  it('exige une session', async () => {
    expect((await get('/api/deposit/options')).status).toBe(401);
  });
});

describe('POST /api/deposits : création', () => {
  it('moov_bf : 201, PENDING, nextAction wait, vue sans identifiant SasPay ni numéro en clair', async () => {
    const { cookie } = await activeUser();
    const phone = payerPhone(0);
    const res = await createDepositRequest(
      cookie,
      { amount: 5000, network: 'moov_bf', phone },
      { harness: h },
    );
    expect(res.status).toBe(201);
    const dep = v.parse(Deposit, await res.json<unknown>());
    expect(dep).toMatchObject({
      status: 'PENDING',
      nextAction: 'wait',
      amount: 5000,
      network: 'moov_bf',
      redirectUrl: null,
    });
    expect(JSON.stringify(dep)).not.toContain(phone);
    // La requête SasPay : montant décimal, e-mail technique, numéro saisi, return_url de suivi, métadonnée.
    const sent = h.fake.control.softpayBodies()[0] as Record<string, unknown>;
    expect(sent).toMatchObject({
      amount: '5000.00',
      currency: 'XOF',
      country: 'BF',
      network: 'moov_bf',
      fee_charge_mode: 'ADD_ON',
      metadata: { deposit_id: dep.id },
      return_url: `http://localhost:5173/caisse/depot/${dep.id}`,
    });
    expect((sent.customer as Record<string, string>).phone).toBe(`+226${phone}`);
    expect((sent.customer as Record<string, string>).email).toMatch(
      /^u-[0-9a-f]{32}@vinbet\.test$/,
    );
  });

  it.each([
    ['1999', 1999, 'amount_out_of_range', 422],
    ['1 000 001', 1_000_001, 'amount_out_of_range', 422],
    ['0', 0, 'amount_out_of_range', 422],
    ['négatif', -5000, 'amount_out_of_range', 422],
    ['décimal', 5000.5, 'validation_failed', 400],
    ['texte', '5000', 'validation_failed', 400],
  ])('montant %s refusé sans appel SasPay (critère 9)', async (_label, amount, code, status) => {
    const { cookie } = await activeUser();
    const res = await createDepositRequest(cookie, {
      amount,
      network: 'moov_bf',
      phone: payerPhone(0),
    });
    expect(res.status).toBe(status);
    expect(await errorCode(res)).toBe(code);
    expect(h.fake.control.softpayBodies()).toHaveLength(0);
  });

  it('bornes acceptées : 2 000 et 1 000 000', async () => {
    const { cookie } = await activeUser();
    expect(
      (
        await createDepositRequest(cookie, {
          amount: 2000,
          network: 'moov_bf',
          phone: payerPhone(9),
        })
      ).status,
    ).toBe(201);
    expect(
      (
        await createDepositRequest(cookie, {
          amount: 1_000_000,
          network: 'moov_bf',
          phone: payerPhone(9),
        })
      ).status,
    ).toBe(201);
  });

  it('réseau absent du pays du compte : network_unavailable', async () => {
    const { cookie } = await activeUser('BF');
    const res = await createDepositRequest(cookie, {
      amount: 5000,
      network: 'wave_sn',
      phone: payerPhone(0),
    });
    expect(res.status).toBe(422);
    expect(await errorCode(res)).toBe('network_unavailable');
    expect(h.fake.control.softpayBodies()).toHaveLength(0);
  });

  it('exige une session et une Idempotency-Key', async () => {
    const { cookie } = await activeUser();
    expect(
      (
        await post(
          '/api/deposits',
          { amount: 5000, network: 'moov_bf', phone: payerPhone(0) },
          { headers: { 'Idempotency-Key': crypto.randomUUID() } },
        )
      ).status,
    ).toBe(401);
    const noKey = await post(
      '/api/deposits',
      { amount: 5000, network: 'moov_bf', phone: payerPhone(0) },
      { cookie },
    );
    expect(noKey.status).toBe(400);
    const badKey = await post(
      '/api/deposits',
      { amount: 5000, network: 'moov_bf', phone: payerPhone(0) },
      { cookie, headers: { 'Idempotency-Key': 'pas-un-uuid' } },
    );
    expect(badKey.status).toBe(400);
  });

  it('refuse une requête sans Origin (CSRF)', async () => {
    const { cookie } = await activeUser();
    const res = await post(
      '/api/deposits',
      { amount: 5000, network: 'moov_bf', phone: payerPhone(0) },
      { cookie, origin: null, headers: { 'Idempotency-Key': crypto.randomUUID() } },
    );
    expect(res.status).toBe(403);
  });
});

describe('numéro débité (critère 23)', () => {
  it('numéro invalide, non mobile ou d’un autre pays : 422 sans appel SasPay', async () => {
    const { cookie } = await activeUser('BF');
    for (const phone of ['12', 'abc', '+22507000000']) {
      const res = await createDepositRequest(cookie, { amount: 5000, network: 'moov_bf', phone });
      expect(res.status).toBe(422);
      expect(['phone_invalid', 'phone_not_mobile']).toContain(await errorCode(res));
    }
    expect(h.fake.control.softpayBodies()).toHaveLength(0);
  });

  it('un autre mobile valide du pays est accepté : c’est lui qui part à SasPay', async () => {
    const { cookie } = await activeUser('BF');
    const other = payerPhone(0);
    const res = await createDepositRequest(cookie, {
      amount: 5000,
      network: 'moov_bf',
      phone: other,
    });
    expect(res.status).toBe(201);
    const sent = h.fake.control.softpayBodies()[0] as { customer: { phone: string } };
    expect(sent.customer.phone).toBe(`+226${other}`);
  });

  it('6e dépôt en 1 h vers le même numéro (même par un autre joueur) : 429', async () => {
    const payer = payerPhone(1);
    const a = await activeUser('BF');
    for (let i = 0; i < 3; i += 1) {
      expect(
        (await createDepositRequest(a.cookie, { amount: 2000, network: 'moov_bf', phone: payer }))
          .status,
      ).toBe(201);
      await closeLeftoverDeposits();
    }
    const b = await activeUser('BF', '70999999');
    for (let i = 0; i < 2; i += 1) {
      expect(
        (await createDepositRequest(b.cookie, { amount: 2000, network: 'moov_bf', phone: payer }))
          .status,
      ).toBe(201);
      await closeLeftoverDeposits();
    }
    const sixth = await createDepositRequest(b.cookie, {
      amount: 2000,
      network: 'moov_bf',
      phone: payer,
    });
    expect(sixth.status).toBe(429);
  });
});

describe('limites par joueur (critère 16)', () => {
  it('3 dépôts ouverts : le 4e est refusé (too_many_open_deposits)', async () => {
    const { cookie } = await activeUser();
    for (let i = 0; i < 3; i += 1) {
      expect(
        (
          await createDepositRequest(cookie, {
            amount: 2000,
            network: 'moov_bf',
            phone: payerPhone(9),
          })
        ).status,
      ).toBe(201);
    }
    const fourth = await createDepositRequest(cookie, {
      amount: 2000,
      network: 'moov_bf',
      phone: payerPhone(9),
    });
    expect(fourth.status).toBe(409);
    expect(await errorCode(fourth)).toBe('too_many_open_deposits');
  });

  it('11e création en 1 h : 429', async () => {
    const { cookie, userId } = await activeUser();
    await withSql(async (sql) => {
      for (let i = 0; i < 10; i += 1) {
        await sql`
          INSERT INTO deposits (user_id, client_key, request_hash, payer_phone, method, network, amount, status, reason)
          VALUES (${userId}, ${crypto.randomUUID()}, decode(${'ab'.repeat(32)}, 'hex'), ${`+22670${String(100000 + i)}`},
                  'softpay', 'moov_bf', 2000, 'FAILED', 'provider_failed')`;
      }
    });
    const res = await createDepositRequest(cookie, {
      amount: 2000,
      network: 'moov_bf',
      phone: payerPhone(0),
    });
    expect(res.status).toBe(429);
    expect(h.fake.control.softpayBodies()).toHaveLength(0);
  });
});

describe('idempotence client (critère 14)', () => {
  it('même clé et même corps : même dépôt, 200, un seul paiement chez SasPay', async () => {
    const { cookie } = await activeUser();
    const key = crypto.randomUUID();
    const body = { amount: 5000, network: 'moov_bf', phone: payerPhone(9) };
    const first = await createDepositRequest(cookie, body, { key });
    const second = await createDepositRequest(cookie, body, { key });
    expect(first.status).toBe(201);
    expect(second.status).toBe(200);
    expect((await second.json<{ id: string }>()).id).toBe((await first.json<{ id: string }>()).id);
    expect(h.fake.control.payments()).toHaveLength(1);
  });

  it('même clé, corps différent : 409 idempotency_conflict', async () => {
    const { cookie } = await activeUser();
    const key = crypto.randomUUID();
    const phone = payerPhone(9);
    await createDepositRequest(cookie, { amount: 5000, network: 'moov_bf', phone }, { key });
    const res = await createDepositRequest(
      cookie,
      { amount: 6000, network: 'moov_bf', phone },
      { key },
    );
    expect(res.status).toBe(409);
    expect(await errorCode(res)).toBe('idempotency_conflict');
  });

  it('créations simultanées avec la même clé : un seul dépôt', async () => {
    const { cookie } = await activeUser();
    const key = crypto.randomUUID();
    const body = { amount: 5000, network: 'moov_bf', phone: payerPhone(9) };
    const results = await Promise.all(
      Array.from({ length: 5 }, async () => createDepositRequest(cookie, body, { key })),
    );
    const ids = new Set(
      await Promise.all(results.map(async (r) => (await r.json<{ id: string }>()).id)),
    );
    expect(ids.size).toBe(1);
    expect(h.fake.control.payments()).toHaveLength(1);
  });
});

describe('propriété des dépôts (critère 18)', () => {
  it('le dépôt d’un autre joueur ou un id inconnu : 404 deposit_not_found identique', async () => {
    const a = await activeUser('BF');
    const created = await createDepositRequest(a.cookie, {
      amount: 5000,
      network: 'moov_bf',
      phone: payerPhone(9),
    });
    const { id } = await created.json<{ id: string }>();
    const b = await activeUser('BF', '70888888');
    const foreign = await get(`/api/deposits/${id}`, { cookie: b.cookie });
    const unknown = await get(`/api/deposits/${crypto.randomUUID()}`, { cookie: b.cookie });
    const malformed = await get('/api/deposits/pas-un-uuid', { cookie: b.cookie });
    for (const res of [foreign, unknown, malformed]) {
      expect(res.status).toBe(404);
      expect(await errorCode(res)).toBe('deposit_not_found');
    }
    expect(await foreign.json<unknown>()).toEqual(await unknown.json<unknown>());
    expect((await get(`/api/deposits/${id}`, { cookie: a.cookie })).status).toBe(200);
    const refresh = await post(`/api/deposits/${id}/refresh`, {}, { cookie: b.cookie });
    expect(refresh.status).toBe(404);
  });

  it('GET /api/deposits/:id : no-store et schéma public', async () => {
    const { cookie } = await activeUser();
    const created = await createDepositRequest(cookie, {
      amount: 5000,
      network: 'moov_bf',
      phone: payerPhone(9),
    });
    const { id } = await created.json<{ id: string }>();
    const res = await get(`/api/deposits/${id}`, { cookie });
    expect(res.headers.get('cache-control')).toBe('no-store');
    v.parse(Deposit, await res.json<unknown>());
    expect((await depositRow(id)).status).toBe('PENDING');
  });
});
