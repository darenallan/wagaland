import { describe, expect, it } from 'vitest';
import type { BetView, RoundView, ServerMessage } from '@vinbet/shared/games/crash';
import { INITIAL_VIEW, reduce, screenOf, withConnection, type RoomView } from './state.ts';

const ID = '3f2b8c1e-5a47-4d0e-9b1c-6e7f8a9b0c1d';
const BET_ID = '9d1c2b3a-4e5f-4a6b-8c7d-0e1f2a3b4c5d';
const HASH = 'a'.repeat(64);

const round = (over: Partial<RoundView> = {}): RoundView => ({
  id: ID,
  nonce: 7,
  phase: 'BETTING',
  commitment: HASH,
  bettingEndsAt: '2026-12-08T10:00:10.000Z',
  startedAt: null,
  endedAt: null,
  resultM100: null,
  serverSeed: null,
  ...over,
});
const bet = (over: Partial<BetView> = {}): BetView => ({
  id: BET_ID,
  stake: 1000,
  autoCashoutM100: null,
  status: 'PLACED',
  cashedM100: null,
  payout: null,
  ...over,
});
const hello = (over: Partial<Extract<ServerMessage, { t: 'hello' }>> = {}): ServerMessage => ({
  v: 1,
  t: 'hello',
  serverTime: '2026-12-08T10:00:00.000Z',
  limits: {
    minBet: 250,
    maxBet: 500000,
    maxPayout: 5000000,
    capM100: 100000,
    minAutoCashoutM100: 101,
    rtpBp: 9700,
  },
  rateMicro: 70,
  round: round(),
  myBet: null,
  history: [],
  bets: { count: 0, total: 0 },
  ...over,
});

describe('reduce', () => {
  it("hello : l'état est celui du serveur (limites, manche, pari, historique)", () => {
    const v = reduce(INITIAL_VIEW, hello({ myBet: bet(), bets: { count: 3, total: 4000 } }));
    expect(v.connection).toBe('online');
    expect(v.limits?.minBet).toBe(250);
    expect(v.myBet?.id).toBe(BET_ID);
    expect(v.bets).toEqual({ count: 3, total: 4000 });
    expect(screenOf(v)).toBe('placed');
  });

  it('round_open efface le pari précédent ; round_start passe en vol', () => {
    let v = reduce(INITIAL_VIEW, hello({ myBet: bet() }));
    v = reduce(v, { v: 1, t: 'round_open', round: round({ id: BET_ID, nonce: 8 }), history: [] });
    expect(v.myBet).toBeNull();
    expect(screenOf(v)).toBe('betting');
    v = reduce(v, {
      v: 1,
      t: 'round_start',
      id: BET_ID,
      startedAt: '2026-12-08T10:00:10.000Z',
      rateMicro: 70,
    });
    expect(v.round?.phase).toBe('RUNNING');
    expect(screenOf(v)).toBe('flying');
    // round_start d'une autre manche : ignoré.
    expect(
      reduce(v, {
        v: 1,
        t: 'round_start',
        id: ID,
        startedAt: '2026-12-08T10:00:10.000Z',
        rateMicro: 70,
      }),
    ).toBe(v);
  });

  it('bet_accepted / bet_rejected / cashed_out / cashout_rejected', () => {
    let v = reduce(INITIAL_VIEW, hello());
    v = reduce(v, { v: 1, t: 'bet_rejected', clientRef: ID, code: 'insufficient_funds' });
    expect(v.betError).toBe('insufficient_funds');
    v = reduce(v, { v: 1, t: 'bet_accepted', clientRef: ID, bet: bet() });
    expect(v.betError).toBeNull();
    expect(v.myBet?.status).toBe('PLACED');
    v = reduce(v, {
      v: 1,
      t: 'round_start',
      id: ID,
      startedAt: '2026-12-08T10:00:10.000Z',
      rateMicro: 70,
    });
    v = reduce(v, { v: 1, t: 'cashout_rejected', betId: BET_ID, code: 'too_late' });
    expect(v.cashoutError).toBe('too_late');
    const before = v.walletTick;
    v = reduce(v, { v: 1, t: 'cashed_out', betId: BET_ID, m100: 250, payout: 2500 });
    expect(v.myBet).toMatchObject({ status: 'WON', cashedM100: 250, payout: 2500 });
    expect(v.walletTick).toBe(before + 1);
    expect(screenOf(v)).toBe('cashed');
    // Un cashed_out pour un autre pari est ignoré.
    expect(reduce(v, { v: 1, t: 'cashed_out', betId: ID, m100: 300, payout: 1 })).toBe(v);
  });

  it('round_end : résultat, historique (sans doublon), pari final, solde à relire', () => {
    let v = reduce(INITIAL_VIEW, hello({ myBet: bet() }));
    const ended = round({
      phase: 'ENDED',
      startedAt: '2026-12-08T10:00:10.000Z',
      endedAt: '2026-12-08T10:00:20.000Z',
      resultM100: 133,
      serverSeed: 'b'.repeat(64),
    });
    v = reduce(v, { v: 1, t: 'round_end', round: ended, you: bet({ status: 'LOST' }) });
    expect(screenOf(v)).toBe('crashed');
    expect(v.history[0]).toEqual({ id: ID, nonce: 7, resultM100: 133 });
    expect(v.walletTick).toBe(1);
    const again = reduce(v, { v: 1, t: 'round_end', round: ended, you: bet({ status: 'LOST' }) });
    expect(again.history).toHaveLength(1);
    // Sans pari : pas de relecture du solde.
    const idle = reduce(INITIAL_VIEW, { v: 1, t: 'round_end', round: ended, you: null });
    expect(idle.walletTick).toBe(0);
  });

  it("l'historique est limité à 20 manches", () => {
    let v = reduce(INITIAL_VIEW, hello());
    for (let i = 0; i < 25; i += 1) {
      const id = `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
      v = reduce(v, {
        v: 1,
        t: 'round_end',
        round: round({
          id,
          nonce: i + 1,
          phase: 'ENDED',
          resultM100: 150,
          serverSeed: 'c'.repeat(64),
        }),
        you: null,
      });
    }
    expect(v.history).toHaveLength(20);
  });

  it('error game_unavailable : maintenance ; un round_open la lève', () => {
    let v = reduce(
      { ...INITIAL_VIEW, connection: 'online' },
      { v: 1, t: 'error', code: 'game_unavailable' },
    );
    expect(v.maintenance).toBe(true);
    expect(screenOf(v)).toBe('maintenance');
    v = reduce(v, { v: 1, t: 'round_open', round: round(), history: [] });
    expect(v.maintenance).toBe(false);
  });
});

describe('screenOf', () => {
  const online = (over: Partial<RoomView> = {}): RoomView => ({
    ...INITIAL_VIEW,
    connection: 'online',
    ...over,
  });
  it('connexion, échec, remplacement', () => {
    expect(screenOf(INITIAL_VIEW)).toBe('connecting');
    expect(screenOf(withConnection(INITIAL_VIEW, 'failed'))).toBe('failed');
    expect(screenOf(withConnection(INITIAL_VIEW, 'replaced'))).toBe('failed');
  });
  it("reconnexion : l'écran de la manche reste affiché (le pari reste actif)", () => {
    const v = online({
      round: round({ phase: 'RUNNING', startedAt: '2026-12-08T10:00:10.000Z' }),
      myBet: bet(),
    });
    expect(screenOf(withConnection(v, 'reconnecting'))).toBe('flying');
  });
  it('salle sans manche : attente', () => {
    expect(screenOf(online())).toBe('waiting');
  });
  it('pari gagné pendant le vol : encaissé', () => {
    const v = online({
      round: round({ phase: 'RUNNING', startedAt: '2026-12-08T10:00:10.000Z' }),
      myBet: bet({ status: 'WON', cashedM100: 200, payout: 2000 }),
    });
    expect(screenOf(v)).toBe('cashed');
  });
});
