import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Bet } from '@vinbet/shared/schemas';
import { ApiClientError } from '#lib/api/client.ts';
import { errorMessage, InstantController, netOf, resultText } from './controller.svelte.ts';

const bet = (over: Partial<Bet>): Bet => ({
  id: '11111111-1111-4111-8111-111111111111',
  game: 'x',
  status: 'WON',
  stake: 1000,
  payout: 1940,
  m100: 194,
  params: {},
  result: {},
  seed: { index: 1, commitment: '0'.repeat(64), clientSeed: 'c', nonce: 1, revealedSeed: null },
  createdAt: '2026-12-12T10:00:00.000Z',
  ...over,
});

describe('résultat affiché', () => {
  it('gain net, perte, mise rendue et perte partielle', () => {
    expect(netOf(bet({}))).toBe(940);
    expect(resultText(bet({}))).toMatch(/^Gagné : \+940/);
    expect(resultText(bet({ status: 'LOST', payout: null, m100: 0 }))).toMatch(/^Perdu : −1\s000/);
    expect(resultText(bet({ payout: 1000, m100: 100 }))).toBe('Mise rendue');
    expect(resultText(bet({ status: 'REFUNDED', payout: null, m100: 100 }))).toBe('Mise rendue');
    expect(netOf(bet({ payout: 500, m100: 50 }))).toBe(-500);
    expect(resultText(bet({ payout: 500, m100: 50 }))).toMatch(/^Perdu en partie : −500/);
  });
});

describe('messages d’erreur', () => {
  it('bornes de mise issues du serveur, réseau, codes connus, repli sur le message', () => {
    const range = new ApiClientError(422, 'bet_out_of_range', 'x', { min: 250, max: 77319 });
    expect(errorMessage(range)).toMatch(/250.*77\s319/);
    expect(errorMessage(new ApiClientError(0, 'network_error', 'x'))).toMatch(/débitée deux fois/);
    expect(errorMessage(new ApiClientError(422, 'insufficient_funds', 'x'))).toBe(
      'Solde insuffisant.',
    );
    expect(errorMessage(new ApiClientError(500, 'unknown_error', 'Message serveur'))).toBe(
      'Message serveur',
    );
    expect(errorMessage(new Error('boom'))).toMatch(/erreur est survenue/);
  });
});

describe('InstantController : mise, clé d’idempotence, animation', () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const rules = {
    engineType: 'coinflip',
    status: 'live',
    limits: { minBet: 250, maxBet: 500000, maxPayout: 5000000 },
    rtpBp: 9700,
    rules: { winM100: 194 },
  };

  function keysOf(): string[] {
    return fetchMock.mock.calls
      .filter((call) => (call[0] as string).endsWith('/bets'))
      .map(
        ([, init]) =>
          (init as RequestInit & { headers: Record<string, string> }).headers['Idempotency-Key'] ??
          '',
      );
  }

  it('une coupure réseau conserve la clé (rejeu sans double débit), un refus définitif la change', async () => {
    const ctrl = new InstantController('x', true);
    ctrl.rules = rules as never;
    ctrl.stakeText = '1000';
    fetchMock.mockRejectedValueOnce(new TypeError('offline'));
    await ctrl.play({ side: 'pile' }, 1200);
    expect(ctrl.phase).toBe('idle');
    expect(ctrl.error).toMatch(/débitée deux fois/);

    fetchMock.mockRejectedValueOnce(new TypeError('offline'));
    await ctrl.play({ side: 'pile' }, 1200);
    const [first, second] = keysOf();
    expect(first).toBeTruthy();
    expect(second).toBe(first);

    fetchMock.mockResolvedValueOnce(
      json(
        { error: { code: 'bet_out_of_range', message: 'x', details: { min: 250, max: 5000 } } },
        422,
      ),
    );
    fetchMock.mockResolvedValue(json(rules));
    await ctrl.play({ side: 'pile' }, 1200);
    expect(ctrl.error).toMatch(/250/);
    // Après un refus définitif, une nouvelle tentative utilise une AUTRE clé.
    fetchMock.mockRejectedValueOnce(new TypeError('offline'));
    await ctrl.play({ side: 'pile' }, 1200);
    expect(keysOf()[3]).not.toBe(first);
  });

  it('un contenu différent change la clé ; le résultat est connu pendant l’animation, le solde relu après', async () => {
    const ctrl = new InstantController('x', true);
    ctrl.rules = rules as never;
    ctrl.stakeText = '1000';
    fetchMock.mockRejectedValueOnce(new TypeError('offline'));
    await ctrl.play({ side: 'pile' }, 0);
    fetchMock.mockRejectedValueOnce(new TypeError('offline'));
    await ctrl.play({ side: 'face' }, 0);
    const [a, b] = keysOf();
    expect(a).not.toBe(b);

    const calls: string[] = [];
    fetchMock.mockImplementation((url: string) => {
      calls.push(url);
      if (url.endsWith('/bets')) return Promise.resolve(json(bet({}), 201));
      if (url.startsWith('/api/wallet')) return Promise.resolve(json({ available: 123 }));
      if (url.startsWith('/api/seeds')) return Promise.resolve(json({}));
      return Promise.resolve(json({ items: [], nextCursor: null }));
    });
    await ctrl.play({ side: 'face' }, 0);
    expect(ctrl.phase).toBe('result');
    expect(ctrl.bet?.status).toBe('WON');
    // `reducedMotion` : pas d'attente ; le solde n'est lu qu'après l'enregistrement du pari.
    expect(calls.findIndex((u) => u.startsWith('/api/wallet'))).toBeGreaterThan(
      calls.findIndex((u) => u.endsWith('/bets')),
    );
    expect(ctrl.balance).toBe(123);
  });

  it('mise invalide : aucun appel réseau', async () => {
    const ctrl = new InstantController('x', true);
    ctrl.rules = rules as never;
    ctrl.stakeText = '10';
    await ctrl.play({ side: 'pile' }, 0);
    expect(ctrl.touched).toBe(true);
    expect(fetchMock).not.toHaveBeenCalled();
    ctrl.stakeText = '999999';
    expect(ctrl.stakeValid).toBe(false);
    ctrl.stakeText = '5 000';
    expect(ctrl.stakeValid).toBe(true);
  });

  it('« Passer » termine l’animation immédiatement', async () => {
    vi.useFakeTimers();
    try {
      const ctrl = new InstantController('x', false);
      let done = false;
      const p = ctrl.animate(4000).then(() => {
        done = true;
      });
      await vi.advanceTimersByTimeAsync(100);
      expect(done).toBe(false);
      ctrl.skip();
      await p;
      expect(done).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});
