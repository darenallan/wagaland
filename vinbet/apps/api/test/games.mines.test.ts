import * as v from 'valibot';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  instantPayout,
  minesM100,
  verifyInstantBet,
  minesState,
  parseMinesConfig,
  type MinesConfig,
} from '@vinbet/shared/games/crash';
import { Bet, BetList, OpenBet, OpenBetResponse } from '@vinbet/shared/schemas';
import { createLogger } from '../src/lib/logger.ts';
import { settleStaleOpenBets } from '../src/games/instant.ts';
import { runInvariantChecks } from '../src/modules/wallet/invariants.ts';
import { env } from 'cloudflare:workers';
import type { Env } from '../src/env.ts';
import { BF_PHONE, errorCode, resetDb, withSql } from './helpers.ts';
import {
  GAMES,
  act,
  cashOf,
  layoutOfBet,
  placeBet,
  player,
  read,
  restoreGames,
  setAllLive,
  setGame,
  snapshotGames,
  type GameSnapshot,
  type TestPlayer,
} from './instant-helpers.ts';
import { withGamesSql } from './games-helpers.ts';

let snapshot: GameSnapshot[];
let config: MinesConfig;
beforeAll(async () => {
  await withGamesSql(async (sql) => {
    snapshot = await snapshotGames(sql);
    await setAllLive(sql);
  });
  const parsed = parseMinesConfig(snapshot.find((g) => g.slug === GAMES.mines)?.config);
  if (!parsed) throw new Error('config mines invalide');
  config = parsed;
});
afterAll(async () => {
  await withGamesSql((sql) => restoreGames(sql, snapshot));
});
beforeEach(resetDb);

const open = (p: TestPlayer, stake: number, mines = 3) =>
  placeBet(p, GAMES.mines, { stake, mines });
const reveal = (p: TestPlayer, id: string, cell: number) =>
  act(p, `/api/games/${GAMES.mines}/bets/${id}/reveal`, { cell });
const cashout = (p: TestPlayer, id: string) =>
  act(p, `/api/games/${GAMES.mines}/bets/${id}/cashout`, {});

/** Cases sûres et pièges d'une partie, recalculés indépendamment de l'API. */
async function layout(p: TestPlayer, bet: OpenBet): Promise<{ mines: number[]; safe: number[] }> {
  const mines = await layoutOfBet(p.userId, bet.seed, config, bet.params.mines);
  const safe = Array.from({ length: config.cells }, (_, i) => i).filter((i) => !mines.includes(i));
  return { mines, safe };
}

async function openBet(p: TestPlayer, stake = 1000, mines = 3): Promise<OpenBet> {
  const res = await open(p, stake, mines);
  expect(res.status).toBe(201);
  return v.parse(OpenBet, await res.json());
}

/** Vieillit la dernière action d'un pari (le trigger interdit de reculer `touched_at` : on le suspend le temps de l'UPDATE). */
async function age(betId: string, hours: number): Promise<void> {
  await withSql(async (sql) => {
    await sql.begin(async (tx) => {
      await tx`ALTER TABLE bets DISABLE TRIGGER bets_guard_row`;
      await tx`UPDATE bets SET touched_at = touched_at - make_interval(hours => ${hours}) WHERE id = ${betId}`;
      await tx`ALTER TABLE bets ENABLE TRIGGER bets_guard_row`;
    });
  });
}

describe('Chasse au trésor : partie', () => {
  it('ouverture : une mise, aucune information sur les pièges, une seule partie ouverte, rotation refusée', async () => {
    const p = await player(BF_PHONE, 100_000);
    const bet = await openBet(p, 2000, 3);
    expect(bet.state).toMatchObject({ picks: [], currentM100: 100, canCashOut: false });
    expect(bet.state.nextM100).toBe(minesM100(25, 3, 1, 9700));
    expect(await cashOf(p.userId)).toBe(98_000);

    const text = await (await read(p, `/api/games/${GAMES.mines}/bets/open`)).text();
    expect(v.parse(OpenBetResponse, JSON.parse(text)).bet?.id).toBe(bet.id);
    for (const forbidden of ['hit', '"mines":[', 'layout', 'revealedSeed":"']) {
      expect(text).not.toContain(forbidden);
    }
    // La disposition n'est écrite nulle part tant que la partie est ouverte.
    await withSql(async (sql) => {
      const rows = await sql<
        { result: Record<string, unknown> }[]
      >`SELECT result FROM bets WHERE id = ${bet.id}`;
      expect(rows[0]?.result).toEqual({ picks: [] });
    });

    const second = await open(p, 1000);
    expect(second.status).toBe(409);
    expect(await errorCode(second)).toBe('bet_in_progress');
    expect(await cashOf(p.userId)).toBe(98_000);

    const rot = await act(p, '/api/seeds/rotate', {});
    expect(rot.status).toBe(409);
    expect(await errorCode(rot)).toBe('seed_in_use');
    expect((await act(p, `/api/games/${GAMES.mines}/bets/${bet.id}/cashout`, {})).status).toBe(409);
  });

  it('paramètres invalides : nombre de pièges hors choix, mise hors bornes', async () => {
    const p = await player(BF_PHONE, 1_000_000);
    for (const mines of [0, 2, 24, 25, -1, 1.5]) {
      expect((await open(p, 1000, mines)).status, `mines=${String(mines)}`).toBe(400);
    }
    expect((await placeBet(p, GAMES.mines, { stake: 1000 })).status).toBe(400);
    expect((await placeBet(p, GAMES.mines, { stake: 1000, mines: 3, side: 'pile' })).status).toBe(
      400,
    );
    const tooMuch = await open(p, 600_000, 3);
    expect(tooMuch.status).toBe(422);
    expect(await errorCode(tooMuch)).toBe('bet_out_of_range');
    expect(await cashOf(p.userId)).toBe(1_000_000);
  });

  it('cases : hors grille refusées, déjà révélée sans effet, encaissement refusé à 0 case', async () => {
    const p = await player(BF_PHONE, 50_000);
    const bet = await openBet(p);
    const { safe } = await layout(p, bet);
    for (const cell of [-1, 25, 1.5, 999]) {
      expect((await reveal(p, bet.id, cell)).status, `cell=${String(cell)}`).toBe(400);
    }
    expect(
      (await act(p, `/api/games/${GAMES.mines}/bets/${bet.id}/reveal`, { cell: 'a' })).status,
    ).toBe(400);
    const none = await cashout(p, bet.id);
    expect(none.status).toBe(409);
    expect(await errorCode(none)).toBe('cashout_unavailable');

    const cell = safe[0] ?? 0;
    const a = v.parse(OpenBet, await (await reveal(p, bet.id, cell)).json());
    const b = v.parse(OpenBet, await (await reveal(p, bet.id, cell)).json());
    expect(b).toEqual(a);
    expect(a.state.picks).toEqual([cell]);
    expect(a.state.canCashOut).toBe(true);
    expect(a.state.currentM100).toBe(minesM100(25, 3, 1, 9700));
  });

  it('encaissement : palier atteint, paiement exact, rejeu identique, partie fermée', async () => {
    const p = await player(BF_PHONE, 50_000);
    const bet = await openBet(p, 3000);
    const { mines, safe } = await layout(p, bet);
    for (const cell of safe.slice(0, 3)) {
      expect((await reveal(p, bet.id, cell)).status).toBe(200);
    }
    const res = await cashout(p, bet.id);
    expect(res.status).toBe(200);
    const done = v.parse(Bet, await res.json());
    const m100 = minesM100(25, 3, 3, 9700);
    expect(done).toMatchObject({ status: 'WON', m100, payout: instantPayout(3000, m100) });
    expect(done.result).toEqual({ picks: safe.slice(0, 3), hit: null, mines });
    expect(await cashOf(p.userId)).toBe(50_000 - 3000 + instantPayout(3000, m100));

    const again = v.parse(Bet, await (await cashout(p, bet.id)).json());
    expect(again).toEqual(done);
    expect(await cashOf(p.userId)).toBe(50_000 - 3000 + instantPayout(3000, m100));
    const late = await reveal(p, bet.id, safe[5] ?? 0);
    expect(late.status).toBe(409);
    expect(await errorCode(late)).toBe('bet_closed');

    // Une nouvelle partie est possible ; la paire est libérée.
    expect((await open(p, 1000)).status).toBe(201);
  });

  it('piège touché : perte, disposition révélée, mise non rendue, partie fermée', async () => {
    const p = await player(BF_PHONE, 50_000);
    const bet = await openBet(p, 2000, 5);
    const { mines, safe } = await layout(p, bet);
    expect((await reveal(p, bet.id, safe[0] ?? 0)).status).toBe(200);
    const res = await reveal(p, bet.id, mines[2] ?? 0);
    expect(res.status).toBe(200);
    const lost = v.parse(Bet, await res.json());
    expect(lost).toMatchObject({ status: 'LOST', payout: null, m100: 0 });
    expect(lost.result).toEqual({ picks: [safe[0]], hit: mines[2], mines });
    expect(await cashOf(p.userId)).toBe(48_000);
    expect(await errorCode(await cashout(p, bet.id))).toBe('bet_closed');
    const list = v.parse(BetList, await (await read(p, `/api/games/${GAMES.mines}/bets`)).json());
    expect(list.items.map((b) => b.id)).toEqual([bet.id]);
  });

  it('grille complète : encaissement automatique au dernier palier (1 piège)', async () => {
    const p = await player(BF_PHONE, 50_000);
    const bet = await openBet(p, 1000, 1);
    const { safe } = await layout(p, bet);
    expect(safe).toHaveLength(24);
    let last: unknown;
    for (const cell of safe) last = await (await reveal(p, bet.id, cell)).json();
    const done = v.parse(Bet, last);
    expect(done.status).toBe('WON');
    expect(done.m100).toBe(minesM100(25, 1, 24, 9700));
    expect(done.payout).toBe(instantPayout(1000, done.m100));
    expect(await cashOf(p.userId)).toBe(50_000 - 1000 + (done.payout ?? 0));
  });

  it('plafond de paiement : encaissement automatique quand le palier suivant le dépasserait', async () => {
    const original = snapshot.find((g) => g.slug === GAMES.mines)?.config ?? {};
    await withGamesSql((sql) =>
      setGame(sql, GAMES.mines, { config: { ...original, maxBet: 200_000, maxPayout: 400_000 } }),
    );
    try {
      const p = await player(BF_PHONE, 500_000);
      const bet = await openBet(p, 200_000, 1);
      const { safe } = await layout(p, bet);
      let last: unknown = null;
      let steps = 0;
      for (const cell of safe) {
        last = await (await reveal(p, bet.id, cell)).json();
        steps += 1;
        if ((last as { status: string }).status !== 'PLACED') break;
      }
      const done = v.parse(Bet, last);
      expect(done.status).toBe('WON');
      expect(done.payout ?? Infinity).toBeLessThanOrEqual(400_000);
      const next = minesM100(25, 1, steps + 1, 9700);
      expect(instantPayout(200_000, next)).toBeGreaterThan(400_000);
      expect(await cashOf(p.userId)).toBe(500_000 - 200_000 + (done.payout ?? 0));
    } finally {
      await withGamesSql((sql) => setGame(sql, GAMES.mines, { config: original }));
    }
  });

  it('la configuration du pari est figée : un changement de config en cours de partie ne la modifie pas', async () => {
    const original = snapshot.find((g) => g.slug === GAMES.mines)?.config ?? {};
    const p = await player(BF_PHONE, 50_000);
    const bet = await openBet(p, 1000, 3);
    await withGamesSql((sql) =>
      setGame(sql, GAMES.mines, { config: { ...original, rtpBp: 9600 } }),
    );
    try {
      const { safe } = await layout(p, bet);
      const next = v.parse(OpenBet, await (await reveal(p, bet.id, safe[0] ?? 0)).json());
      expect(next.state.currentM100).toBe(minesM100(25, 3, 1, 9700));
    } finally {
      await withGamesSql((sql) => setGame(sql, GAMES.mines, { config: original }));
    }
  });

  it("maintenance : l'encaissement reste possible, pas la révélation", async () => {
    const p = await player(BF_PHONE, 50_000);
    const bet = await openBet(p);
    const { safe } = await layout(p, bet);
    expect((await reveal(p, bet.id, safe[0] ?? 0)).status).toBe(200);
    await withGamesSql((sql) => setGame(sql, GAMES.mines, { status: 'maintenance' }));
    try {
      expect(await errorCode(await reveal(p, bet.id, safe[1] ?? 0))).toBe('game_unavailable');
      const res = await cashout(p, bet.id);
      expect(res.status).toBe(200);
      expect(v.parse(Bet, await res.json()).status).toBe('WON');
    } finally {
      await withGamesSql((sql) => setGame(sql, GAMES.mines, { status: 'live' }));
    }
  });
});

describe('Chasse au trésor : vérification', () => {
  it('après rotation, parties encaissée, perdue et remboursée se vérifient avec le code partagé', async () => {
    const p = await player(BF_PHONE, 100_000);
    const won = await openBet(p, 2000, 3);
    const w = await layout(p, won);
    for (const cell of w.safe.slice(0, 2)) await reveal(p, won.id, cell);
    await cashout(p, won.id);
    const lost = await openBet(p, 2000, 5);
    const l = await layout(p, lost);
    await reveal(p, lost.id, l.mines[0] ?? 0);
    // Partie vide abandonnée : remboursée par le cron.
    const empty = await openBet(p, 2000, 1);
    await age(empty.id, 2);
    await withGamesSql((sql) =>
      settleStaleOpenBets(sql, env as unknown as Env, createLogger('error')),
    );

    const before = v.parse(BetList, await (await read(p, `/api/games/${GAMES.mines}/bets`)).json());
    expect(before.items).toHaveLength(3);
    expect(await verifyInstantBet('mines', before.items[0] as never)).toEqual({
      state: 'unrevealed',
    });

    expect((await act(p, '/api/seeds/rotate', {})).status).toBe(200);
    const after = v.parse(BetList, await (await read(p, `/api/games/${GAMES.mines}/bets`)).json());
    expect(after.items.map((b) => b.status).sort()).toEqual(['LOST', 'REFUNDED', 'WON']);
    for (const b of after.items) {
      expect(await verifyInstantBet('mines', b), b.status).toEqual({
        state: 'checked',
        commitmentOk: true,
        resultOk: true,
        paymentOk: true,
      });
    }
  });
});

describe('Chasse au trésor : parties abandonnées (cron)', () => {
  const log = createLogger('error');
  const sweep = () => withGamesSql((sql) => settleStaleOpenBets(sql, env as unknown as Env, log));

  it('aucune case : remboursée ; au moins une case : encaissée au palier ; deuxième passage sans effet', async () => {
    const empty = await player(BF_PHONE, 50_000);
    const emptyBet = await openBet(empty, 2000);
    const played = await player('70123457', 50_000);
    const playedBet = await openBet(played, 4000);
    const { safe } = await layout(played, playedBet);
    await reveal(played, playedBet.id, safe[0] ?? 0);
    await reveal(played, playedBet.id, safe[1] ?? 0);
    const fresh = await player('70123458', 50_000);
    const freshBet = await openBet(fresh, 1000);

    // Rien n'est encore échu.
    expect((await sweep()).expired).toBe(0);
    await age(emptyBet.id, 2);
    await age(playedBet.id, 2);

    expect((await sweep()).expired).toBe(2);
    expect(await cashOf(empty.userId)).toBe(50_000);
    const m100 = minesM100(25, 3, 2, 9700);
    expect(await cashOf(played.userId)).toBe(50_000 - 4000 + instantPayout(4000, m100));
    expect(await cashOf(fresh.userId)).toBe(49_000);
    expect((await sweep()).expired).toBe(0);
    expect(await cashOf(played.userId)).toBe(50_000 - 4000 + instantPayout(4000, m100));

    const list = v.parse(
      BetList,
      await (await read(played, `/api/games/${GAMES.mines}/bets`)).json(),
    );
    expect(list.items[0]).toMatchObject({ status: 'WON', m100 });
    const refunded = v.parse(
      BetList,
      await (await read(empty, `/api/games/${GAMES.mines}/bets`)).json(),
    );
    expect(refunded.items[0]).toMatchObject({ status: 'REFUNDED', payout: null });
    expect((await cashout(fresh, freshBet.id)).status).toBe(409);

    await withSql(async (sql) => {
      const bad = (await runInvariantChecks(sql)).filter((r) => r.violations.length > 0);
      expect(bad).toEqual([]);
    });
  });

  it("l'encaissement du joueur et le cron en même temps : un seul règlement", async () => {
    const p = await player(BF_PHONE, 50_000);
    const bet = await openBet(p, 5000);
    const { safe } = await layout(p, bet);
    await reveal(p, bet.id, safe[0] ?? 0);
    await age(bet.id, 2);
    const [res] = await Promise.all([cashout(p, bet.id), sweep()]);
    expect([200, 409]).toContain(res.status);
    const state = minesState(config, 5000, 3, [safe[0] ?? 0]);
    expect(await cashOf(p.userId)).toBe(50_000 - 5000 + state.currentPayout);
    await withSql(async (sql) => {
      const n = await sql<{ n: number }[]>`
        SELECT count(*)::int AS n FROM ledger_entries WHERE ref_type = 'bet' AND ref_id = ${bet.id} AND kind = 'bet_win'`;
      expect(n[0]?.n).toBe(1);
    });
  });
});
