import payoutVectors from '@vinbet/shared/test-vectors/payout-order.json';
import { describe, expect, it } from 'vitest';
import { createLogger } from '../../lib/logger.ts';
import { assertRelayUrl, PayoutRelayConfigError } from './config.ts';
import { createPayoutRelayClient } from './client.ts';
import { signPayoutOrder } from './signature.ts';
import type { PayoutOrder } from './types.ts';

const vectors = payoutVectors as {
  key: string;
  valid: { timestamp: string; body: string; signature: string }[];
  invalid: { name: string; timestamp: string; body: string; signature: string }[];
};

const ORDER: PayoutOrder = {
  orderId: '6f1c2b9e-4d3a-4b8e-9c1d-2a3b4c5d6e7f',
  country: 'BF',
  network: 'orange_bf',
  msisdn: '+22670123456',
  amount: 5000,
  currency: 'XOF',
  issuedAt: 1_780_000_000,
  expiresAt: 1_780_000_120,
};
const PAYOUT_ID = 'a4b5c6d7-e8f9-4a0b-8c1d-2e3f4a5b6c7d';

function client(handler: (req: Request) => Response | Promise<Response>, timeout = 200) {
  const calls: Request[] = [];
  const c = createPayoutRelayClient(
    {
      baseUrl: 'https://relay.example.invalid/',
      hmacKey: vectors.key,
      accessClientId: 'id',
      accessClientSecret: 'secret',
      sendTimeoutMs: timeout,
      verifyTimeoutMs: timeout,
      now: () => 1_780_000_000_000,
      fetch: async (input, init) => {
        const req = new Request(input, init);
        calls.push(req.clone());
        return handler(req);
      },
    },
    createLogger('error'),
  );
  return { c, calls };
}

describe('signature des ordres', () => {
  it('reproduit les vecteurs partagés avec le relais Go', async () => {
    for (const v of vectors.valid)
      expect(await signPayoutOrder(vectors.key, v.timestamp, v.body)).toBe(v.signature);
  });

  it('les vecteurs invalides ne correspondent jamais', async () => {
    for (const v of vectors.invalid)
      expect(await signPayoutOrder(vectors.key, v.timestamp, v.body)).not.toBe(v.signature);
  });
});

describe('sendPayout', () => {
  it('signe le corps brut et envoie les en-têtes Cloudflare Access', async () => {
    const { c, calls } = client(() => Response.json({ outcome: 'accepted', payoutId: PAYOUT_ID }));
    const out = await c.sendPayout(ORDER);
    expect(out).toEqual({ outcome: 'accepted', payoutId: PAYOUT_ID });
    const req = calls[0];
    expect(req?.url).toBe('https://relay.example.invalid/v1/payouts');
    const raw = (await req?.text()) ?? '';
    expect(JSON.parse(raw)).toEqual(ORDER);
    expect(req?.headers.get('X-Order-Timestamp')).toBe('1780000000');
    expect(req?.headers.get('X-Order-Signature')).toBe(
      await signPayoutOrder(vectors.key, '1780000000', raw),
    );
    expect(req?.headers.get('CF-Access-Client-Id')).toBe('id');
    expect(req?.headers.get('CF-Access-Client-Secret')).toBe('secret');
  });

  it('un refus définitif de SasPay est « rejected »', async () => {
    const { c } = client(() =>
      Response.json({ outcome: 'rejected', code: 'insufficient_balance' }),
    );
    expect(await c.sendPayout(ORDER)).toEqual({
      outcome: 'rejected',
      code: 'insufficient_balance',
    });
  });

  it.each([
    [
      'incertitude du relais',
      () => Response.json({ outcome: 'unknown', code: 'transport' }),
      false,
    ],
    [
      'relais qui refuse (422)',
      () => Response.json({ error: 'invalid_order' }, { status: 422 }),
      true,
    ],
    ['relais en pause (503)', () => Response.json({ error: 'paused' }, { status: 503 }), true],
    [
      'signature refusée (401)',
      () => Response.json({ error: 'unauthorized' }, { status: 401 }),
      true,
    ],
    [
      'redirection',
      () => new Response(null, { status: 302, headers: { Location: 'https://evil.invalid' } }),
      true,
    ],
    ['corps illisible', () => new Response('<html>', { status: 200 }), false],
    ['accepted sans payoutId', () => Response.json({ outcome: 'accepted' }), false],
    ['issue inconnue', () => Response.json({ outcome: 'ok' }), false],
  ] as const)('%s : jamais une libération de fonds', async (_name, handler, relayRefused) => {
    const { c } = client(handler);
    const out = await c.sendPayout(ORDER);
    expect(out.outcome).toBe('unknown');
    if (out.outcome === 'unknown') expect(out.relayRefused).toBe(relayRefused);
  });

  it('délai dépassé et erreur réseau : incertain', async () => {
    const slow = client(
      (req) =>
        new Promise<Response>((_resolve, reject) => {
          req.signal.addEventListener('abort', () => {
            reject(new DOMException('aborted', 'AbortError'));
          });
        }),
      30,
    );
    expect(await slow.c.sendPayout(ORDER)).toMatchObject({ outcome: 'unknown', code: 'timeout' });
    const down = client(() => {
      throw new TypeError('connexion refusée');
    });
    expect(await down.c.sendPayout(ORDER)).toMatchObject({ outcome: 'unknown', code: 'network' });
  });
});

describe('verifyPayout', () => {
  it('traduit la réponse du relais en entiers XOF', async () => {
    const { c, calls } = client(() =>
      Response.json({
        providerStatus: 'SUCCESS',
        netAmount: 4950,
        requestedAmount: 5000,
        currency: 'XOF',
        flowDirection: 'OUTBOUND',
      }),
    );
    expect(await c.verifyPayout(PAYOUT_ID)).toEqual({
      outcome: 'verified',
      status: 'SUCCESS',
      netAmount: 4950,
      requestedAmount: 5000,
      currency: 'XOF',
      flowDirection: 'OUTBOUND',
    });
    expect(await calls[0]?.json()).toEqual({ payoutId: PAYOUT_ID });
  });

  it('statut inconnu = UNKNOWN (jamais traité comme un échec)', async () => {
    const { c } = client(() => Response.json({ providerStatus: 'REVERSED', netAmount: null }));
    expect(await c.verifyPayout(PAYOUT_ID)).toMatchObject({
      outcome: 'verified',
      status: 'UNKNOWN',
    });
  });

  it.each([
    ['unknown du relais', () => Response.json({ outcome: 'unknown' })],
    ['erreur 500', () => new Response('x', { status: 500 })],
    ['montant décimal', () => Response.json({ providerStatus: 'SUCCESS', netAmount: 49.5 })],
  ])('%s : incertain', async (_name, handler) => {
    const { c } = client(handler);
    expect((await c.verifyPayout(PAYOUT_ID)).outcome).toBe('unknown');
  });
});

describe('assertRelayUrl', () => {
  it('https partout, http://localhost seulement en local', () => {
    expect(assertRelayUrl('production', 'https://relay.example.invalid/')).toBe(
      'https://relay.example.invalid',
    );
    expect(assertRelayUrl('local', 'http://localhost:8788/relay')).toBe(
      'http://localhost:8788/relay',
    );
    expect(() => assertRelayUrl('production', 'http://localhost:8788')).toThrow(
      PayoutRelayConfigError,
    );
    expect(() => assertRelayUrl('staging', 'http://relay.example.invalid')).toThrow(
      PayoutRelayConfigError,
    );
    expect(() => assertRelayUrl('local', 'http://evil.invalid')).toThrow(PayoutRelayConfigError);
    expect(() => assertRelayUrl('production', 'https://u:p@relay.example.invalid')).toThrow(
      PayoutRelayConfigError,
    );
  });
});
