import { describe, expect, it } from 'vitest';
import { createLogger } from '../../lib/logger.ts';
import { createSaspayClient, unwrapEnvelope } from './client.ts';
import { ProviderError } from './types.ts';

const BASE = 'http://localhost:8788/api/v1';
const ID = '0b1d6c1e-5f6a-4a4b-9c55-1f2a3b4c5d6e';

type Handler = (url: URL, init: RequestInit) => Response | Promise<Response>;

function client(handler: Handler) {
  const calls: { url: URL; init: RequestInit }[] = [];
  const c = createSaspayClient(
    {
      baseUrl: BASE,
      apiKey: 'sk_test_unit',
      fetch: async (input, init) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        calls.push({ url, init: init ?? {} });
        return handler(url, init ?? {});
      },
    },
    createLogger('error'),
  );
  return { c, calls };
}

function bodyText(init: RequestInit | undefined): string {
  return typeof init?.body === 'string' ? init.body : '';
}

const json = (body: unknown, status = 200) => Response.json(body, { status });
const wrap = (data: unknown) => ({ success: true, data, code: 200 });

const verifyBody = {
  id: ID,
  status: 'SUCCESS',
  flow_direction: 'INBOUND',
  currency: 'XOF',
  requested_amount: '5000.00',
  net_amount: '5000.00',
  debited_amount: '5150.00',
  external_reference: 'REF1',
};

describe('enveloppes (critère 22)', () => {
  it.each([
    ['plate', (b: unknown) => b],
    ['enveloppée', wrap],
  ])('verifyPayment, forme %s : mêmes résultats', async (_name, shape) => {
    const { c } = client(() => json(shape(verifyBody)));
    expect(await c.verifyPayment(ID)).toEqual({
      id: ID,
      status: 'SUCCESS',
      flowDirection: 'INBOUND',
      currency: 'XOF',
      requestedAmount: 5000,
      netAmount: 5000,
      debitedAmount: 5150,
      externalReference: 'REF1',
    });
  });

  it('unwrapEnvelope : { success: false } → erreur HTTP typée', () => {
    expect(() =>
      unwrapEnvelope({
        success: false,
        error: { message: 'x', code: 'invalid_method' },
        code: 422,
      }),
    ).toThrow(ProviderError);
  });

  it('statut inconnu → UNKNOWN (jamais SUCCESS)', async () => {
    const { c } = client(() => json({ ...verifyBody, status: 'PROCESSING_X' }));
    expect((await c.verifyPayment(ID)).status).toBe('UNKNOWN');
  });

  it('montant décimal → null (anomalie), jamais arrondi', async () => {
    const { c } = client(() => json({ ...verifyBody, requested_amount: '5000.50' }));
    expect((await c.verifyPayment(ID)).requestedAmount).toBeNull();
  });

  it('champ obligatoire absent ou corps vide → invalid_response', async () => {
    const missing = client(() => json({ status: 'SUCCESS' }));
    await expect(missing.c.verifyPayment(ID)).rejects.toMatchObject({ kind: 'invalid_response' });
    const empty = client(() => new Response('', { status: 200 }));
    await expect(empty.c.verifyPayment(ID)).rejects.toMatchObject({ kind: 'invalid_response' });
  });
});

describe('erreurs HTTP', () => {
  it.each([
    [401, 'auth'],
    [403, 'auth'],
    [409, 'conflict'],
    [422, 'rejected'],
    [404, 'rejected'],
    [429, 'rate_limited'],
    [500, 'unavailable'],
    [503, 'unavailable'],
  ])('%i → %s', async (status, kind) => {
    const { c } = client(() => json({ code: 'prepayment_otp_missing' }, status));
    await expect(c.verifyPayment(ID)).rejects.toMatchObject({ kind });
  });

  it('code d’erreur SasPay plat ou enveloppé', async () => {
    const flat = client(() => json({ code: 'otp_confirmation_failed' }, 422));
    await expect(flat.c.confirmOtp(ID, '123456')).rejects.toMatchObject({
      providerCode: 'otp_confirmation_failed',
    });
    const wrapped = client(() =>
      json(
        { success: false, error: { message: 'x', code: 'otp_confirmation_failed' }, code: 422 },
        422,
      ),
    );
    await expect(wrapped.c.confirmOtp(ID, '123456')).rejects.toMatchObject({
      providerCode: 'otp_confirmation_failed',
    });
  });

  it('redirection 3xx : rejetée, jamais suivie', async () => {
    const { c, calls } = client(
      () => new Response(null, { status: 302, headers: { Location: 'https://evil.example/' } }),
    );
    await expect(c.verifyPayment(ID)).rejects.toMatchObject({ kind: 'invalid_response' });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.init.redirect).toBe('manual');
  });

  it('délai dépassé → timeout ; réseau coupé → unavailable', async () => {
    const slow = createSaspayClient(
      {
        baseUrl: BASE,
        apiKey: 'k',
        readTimeoutMs: 20,
        fetch: (_input, init) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(init.signal?.reason as Error));
          }),
      },
      createLogger('error'),
    );
    await expect(slow.verifyPayment(ID)).rejects.toMatchObject({ kind: 'timeout' });
    const down = client(() => {
      throw new TypeError('fetch failed');
    });
    await expect(down.c.verifyPayment(ID)).rejects.toMatchObject({ kind: 'unavailable' });
  });
});

describe('initPayment', () => {
  const input = {
    depositId: ID,
    amount: 5000,
    country: 'BF',
    network: 'orange_bf',
    phone: '+22670123450',
    firstName: 'Awa',
    lastName: 'Traoré',
    email: 'u-abc@vinbet.test',
    returnUrl: 'http://localhost:5173/caisse/depot/x',
  };

  it('corps conforme au § 5.1, Idempotency-Key = id du dépôt, clé en Bearer', async () => {
    const { c, calls } = client(() => json({ id: ID, status: 'PENDING', checkout_url: '' }, 201));
    const res = await c.initPayment({ ...input, otp: '482913' });
    expect(res).toEqual({ paymentId: ID, status: 'PENDING', checkoutUrl: null });
    const sent = calls[0];
    const headers = sent?.init.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer sk_test_unit');
    expect(headers['Idempotency-Key']).toBe(ID);
    expect(JSON.parse(bodyText(sent?.init))).toEqual({
      amount: '5000.00',
      currency: 'XOF',
      country: 'BF',
      network: 'orange_bf',
      description: 'Dépôt VinBet',
      customer: {
        email: 'u-abc@vinbet.test',
        first_name: 'Awa',
        last_name: 'Traoré',
        phone: '+22670123450',
      },
      fee_charge_mode: 'ADD_ON',
      return_url: 'http://localhost:5173/caisse/depot/x',
      otp: '482913',
      metadata: { deposit_id: ID },
    });
  });

  it('sans otp : aucun champ otp ; checkout_url non vide → redirection', async () => {
    const { c, calls } = client(() =>
      json({ id: ID, status: 'PENDING', checkout_url: 'https://pay.example/x' }, 201),
    );
    const res = await c.initPayment(input);
    expect(res.checkoutUrl).toBe('https://pay.example/x');
    expect(JSON.parse(bodyText(calls[0]?.init))).not.toHaveProperty('otp');
  });
});

describe('listTransactions : pagination par curseur', () => {
  it('suit le curseur, jamais l’URL `next` (une seule destination)', async () => {
    const rows = (n: number) =>
      Array.from({ length: n }, (_, i) => ({
        id: crypto.randomUUID(),
        status: 'SUCCESS',
        flow_direction: 'INBOUND',
        currency: 'XOF',
        requested_amount: '1000.00',
        net_amount: '1000.00',
        created_at: String(i),
      }));
    let page = 0;
    const { c, calls } = client(() => {
      page += 1;
      return json({
        results: rows(2),
        next: page < 3 ? `https://evil.example/api/v1/transactions/?cursor=c${String(page)}` : null,
      });
    });
    const out = await c.listTransactions(new Date('2026-12-05T00:00:00Z'));
    expect(out).toHaveLength(6);
    expect(calls.map((x) => x.url.origin)).toEqual([
      'http://localhost:8788',
      'http://localhost:8788',
      'http://localhost:8788',
    ]);
    expect(calls[0]?.url.searchParams.get('flow_direction')).toBe('INBOUND');
    expect(calls[1]?.url.searchParams.get('cursor')).toBe('c1');
  });
});

describe('getMyRates', () => {
  it('bornes de palier arrondies de façon prudente, OTP et disponibilité', async () => {
    const { c } = client(() =>
      json([
        {
          country_code: 'BF',
          network_code: 'orange_bf',
          payin: {
            available: true,
            otp_required: true,
            otp_instructions: 'Composez *144*4*6#',
            tiers: [
              { min_amount: '1000.00', max_amount: '500000.00' },
              { min_amount: '500000.01', max_amount: '1500000.99' },
            ],
          },
        },
        { country_code: 'BF', network_code: 'moov_bf', payin: null },
      ]),
    );
    const rates = await c.getMyRates();
    expect(rates[0]).toMatchObject({
      networkCode: 'orange_bf',
      payinAvailable: true,
      otpRequired: true,
      minAmount: 1000,
      maxAmount: 1_500_000,
    });
    expect(rates[1]).toMatchObject({
      networkCode: 'moov_bf',
      payinAvailable: false,
      minAmount: null,
    });
  });
});

describe('getMyRates — retrait', () => {
  it('paliers de frais de payout en entiers et millièmes de pour cent', async () => {
    const { c } = client(() =>
      json([
        {
          country_code: 'CI',
          network_code: 'orange_ci',
          payout: {
            available: true,
            tiers: [
              {
                min_amount: '0.00',
                max_amount: '500000.00',
                percent: '1.800',
                fixed: '0.00',
                floor_amount: null,
                cap_amount: '5000.00',
              },
              { min_amount: 'oups', max_amount: null, percent: '1.0' },
            ],
          },
        },
        { country_code: 'CI', network_code: 'mtn_ci' },
        {
          country_code: 'CI',
          network_code: 'moov_ci',
          payout: { available: true, otp_required: true },
        },
      ]),
    );
    const rates = await c.getMyRates();
    expect(rates[0]).toMatchObject({
      payoutAvailable: true,
      payinAvailable: false,
      // Le palier illisible est ignoré : il ne sert qu'à une estimation.
      payoutTiers: [
        { minAmount: 0, maxAmount: 500_000, percentMilli: 1800, fixed: 0, floor: null, cap: 5000 },
      ],
    });
    expect(rates[1]).toMatchObject({ payoutAvailable: false, payoutTiers: [] });
    // Un réseau de retrait qui exige un OTP n'est pas géré en L5 : jamais proposé.
    expect(rates[2]).toMatchObject({ payoutAvailable: false });
  });
});
