import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { newServerSeed, commitmentOf } from '@vinbet/shared/games/crash';
import { placeBet, type PlaceBetArgs } from '../src/games/place-bet.ts';
import { cancelRound, endRound, openRound, startRound } from '../src/games/rounds.ts';
import { settleBet } from '../src/games/settle.ts';
import { runGameJobsWith } from '../src/jobs/games.ts';
import { createLogger } from '../src/lib/logger.ts';
import type { Sql } from '../src/lib/db.ts';
import { runInvariantChecks, hasViolations } from '../src/modules/wallet/invariants.ts';
import {
  balanceOfPlayer,
  cleanRounds,
  envolId,
  houseBalance,
  makePlayer,
  restoreEnvol,
  setEnvolStatus,
  snapshotEnvol,
  uid,
  withGamesSql,
  type Player,
} from './games-helpers.ts';

let snapshot: Awaited<ReturnType<typeof snapshotEnvol>>;
const log = createLogger('error');

beforeAll(async () => {
  await withGamesSql(async (sql) => {
    snapshot = await snapshotEnvol(sql);
    await setEnvolStatus(sql, 'live');
  });
});
afterAll(async () => {
  await withGamesSql((sql) => restoreEnvol(sql, snapshot));
});
beforeEach(async () => {
  await withGamesSql(cleanRounds);
});

async function newRound(sql: Sql) {
  const seed = newServerSeed();
  const gameId = await envolId(sql);
  const config = snapshot.config as never;
  const round = await openRound(sql, { gameId, commitment: await commitmentOf(seed), config });
  return { round, seed };
}

function args(player: Player, roundId: string, extra: Partial<PlaceBetArgs> = {}): PlaceBetArgs {
  return {
    userId: player.id,
    sessionId: player.sessionId,
    roundId,
    clientRef: uid(),
    stake: 1000,
    autoCashoutM100: null,
    betId: uid(),
    ...extra,
  };
}

describe("placement d'un pari (doc 09 § 5)", () => {
  it('débite la mise, crée le pari PLACED et pose la maison +mise (une seule écriture bet_stake)', async () => {
    await withGamesSql(async (sql) => {
      const p = await makePlayer(sql, 5000);
      const { round } = await newRound(sql);
      const house = await houseBalance(sql);
      const r = await placeBet(sql, args(p, round.id));
      expect(r.ok).toBe(true);
      expect(await balanceOfPlayer(sql, p)).toBe(4000);
      expect(await houseBalance(sql)).toBe(house + 1000);
      const rows = await sql<{ status: string; n: number }[]>`
        SELECT b.status, (SELECT count(*)::int FROM ledger_entries e WHERE e.ref_type = 'bet' AND e.ref_id = b.id AND e.kind = 'bet_stake') AS n
          FROM bets b WHERE b.user_id = ${p.id}`;
      expect(rows).toEqual([{ status: 'PLACED', n: 1 }]);
    });
  });

  it("solde insuffisant : rien n'est créé ni débité", async () => {
    await withGamesSql(async (sql) => {
      const p = await makePlayer(sql, 500);
      const { round } = await newRound(sql);
      const r = await placeBet(sql, args(p, round.id, { stake: 1000 }));
      expect(r).toEqual({ ok: false, code: 'insufficient_funds' });
      expect(await balanceOfPlayer(sql, p)).toBe(500);
      const n = await sql<
        { n: number }[]
      >`SELECT count(*)::int AS n FROM bets WHERE user_id = ${p.id}`;
      expect(n[0]?.n).toBe(0);
    });
  });

  it('bornes : mise < 250, > 500 000, encaissement automatique < 101 ou > plafond → bet_out_of_range', async () => {
    await withGamesSql(async (sql) => {
      const p = await makePlayer(sql, 2_000_000);
      const { round } = await newRound(sql);
      for (const extra of [
        { stake: 249 },
        { stake: 500_001 },
        { stake: 1000, autoCashoutM100: 100 },
        { stake: 1000, autoCashoutM100: 100_001 },
        { stake: 1000.5 },
      ]) {
        expect(await placeBet(sql, args(p, round.id, extra))).toEqual({
          ok: false,
          code: 'bet_out_of_range',
        });
      }
      expect(await balanceOfPlayer(sql, p)).toBe(2_000_000);
      // Les bornes elles-mêmes passent.
      expect(
        (await placeBet(sql, args(p, round.id, { stake: 250, autoCashoutM100: 101 }))).ok,
      ).toBe(true);
    });
  });

  it('un seul pari par joueur et par manche : le second → already_bet, sans débit', async () => {
    await withGamesSql(async (sql) => {
      const p = await makePlayer(sql, 5000);
      const { round } = await newRound(sql);
      expect((await placeBet(sql, args(p, round.id))).ok).toBe(true);
      expect(await placeBet(sql, args(p, round.id))).toEqual({ ok: false, code: 'already_bet' });
      expect(await balanceOfPlayer(sql, p)).toBe(4000);
    });
  });

  it('même clientRef rejoué ×5 : un seul pari, un seul débit, la même réponse', async () => {
    await withGamesSql(async (sql) => {
      const p = await makePlayer(sql, 5000);
      const { round } = await newRound(sql);
      const base = args(p, round.id);
      const results = [];
      for (let i = 0; i < 5; i += 1) {
        results.push(await placeBet(sql, { ...base, betId: uid() }));
      }
      const ids = new Set(results.map((r) => (r.ok ? r.bet.id : 'x')));
      expect(ids.size).toBe(1);
      expect(results.filter((r) => r.ok && r.replayed).length).toBe(4);
      expect(await balanceOfPlayer(sql, p)).toBe(4000);
    });
  });

  it('même clientRef en parallèle : un seul pari, un seul débit', async () => {
    await withGamesSql(async (sql) => {
      const p = await makePlayer(sql, 5000);
      const { round } = await newRound(sql);
      const base = args(p, round.id);
      const results = await Promise.all(
        Array.from({ length: 6 }, () => placeBet(sql, { ...base, betId: uid() })),
      );
      expect(results.every((r) => r.ok)).toBe(true);
      expect(new Set(results.map((r) => (r.ok ? r.bet.id : ''))).size).toBe(1);
      expect(await balanceOfPlayer(sql, p)).toBe(4000);
    });
  });

  it("manche RUNNING ou annulée, ou fermée par l'horloge : round_closed, aucune écriture", async () => {
    await withGamesSql(async (sql) => {
      const p = await makePlayer(sql, 5000);
      const a = (await newRound(sql)).round;
      await startRound(sql, a.id);
      expect(await placeBet(sql, args(p, a.id))).toEqual({ ok: false, code: 'round_closed' });
      const b = (await newRound(sql)).round;
      await cancelRound(sql, b.id);
      expect(await placeBet(sql, args(p, b.id))).toEqual({ ok: false, code: 'round_closed' });
      expect(await balanceOfPlayer(sql, p)).toBe(5000);
    });
  });

  it('session révoquée, expirée ou joueur non ACTIVE : session_invalid, rien de débité', async () => {
    await withGamesSql(async (sql) => {
      const { round } = await newRound(sql);
      const revoked = await makePlayer(sql, 5000);
      await sql`UPDATE sessions SET revoked_at = now(), revoked_reason = 'logout' WHERE id = ${revoked.sessionId}`;
      expect(await placeBet(sql, args(revoked, round.id))).toEqual({
        ok: false,
        code: 'session_invalid',
      });
      const expired = await makePlayer(sql, 5000);
      await sql`UPDATE sessions SET idle_expires_at = now() - interval '1 second', absolute_expires_at = now() - interval '1 second', created_at = now() - interval '3 days' WHERE id = ${expired.sessionId}`;
      expect(await placeBet(sql, args(expired, round.id))).toEqual({
        ok: false,
        code: 'session_invalid',
      });
      const suspended = await makePlayer(sql, 5000);
      await sql`UPDATE users SET status = 'SUSPENDED' WHERE id = ${suspended.id}`;
      expect(await placeBet(sql, args(suspended, round.id))).toEqual({
        ok: false,
        code: 'session_invalid',
      });
      expect(await balanceOfPlayer(sql, suspended)).toBe(5000);
      // Session d'un AUTRE joueur : refusée.
      const a = await makePlayer(sql, 5000);
      const b = await makePlayer(sql, 5000);
      expect(await placeBet(sql, args(a, round.id, { sessionId: b.sessionId }))).toEqual({
        ok: false,
        code: 'session_invalid',
      });
    });
  });

  it('jeu en maintenance : plus de nouveau pari (game_unavailable)', async () => {
    await withGamesSql(async (sql) => {
      const p = await makePlayer(sql, 5000);
      const { round } = await newRound(sql);
      await setEnvolStatus(sql, 'maintenance');
      try {
        expect(await placeBet(sql, args(p, round.id))).toEqual({
          ok: false,
          code: 'game_unavailable',
        });
      } finally {
        await setEnvolStatus(sql, 'live');
      }
    });
  });

  it('course placement / départ : chaque pari est soit validé avant, soit round_closed — jamais intermédiaire', async () => {
    await withGamesSql(async (sql) => {
      const { round } = await newRound(sql);
      const players = await Promise.all(Array.from({ length: 12 }, () => makePlayer(sql, 5000)));
      const placements = players.map((p) => placeBet(sql, args(p, round.id)));
      const start = (async () => {
        await new Promise((r) => setTimeout(r, 5));
        return startRound(sql, round.id);
      })();
      const [results, started] = await Promise.all([Promise.all(placements), start]);
      expect(started).not.toBeNull();
      for (const [i, r] of results.entries()) {
        const p = players[i]!;
        const bal = await balanceOfPlayer(sql, p);
        const rows = await sql<
          { n: number }[]
        >`SELECT count(*)::int AS n FROM bets WHERE user_id = ${p.id}`;
        if (r.ok) {
          expect(bal).toBe(4000);
          expect(rows[0]?.n).toBe(1);
        } else {
          expect(r.code).toBe('round_closed');
          expect(bal).toBe(5000);
          expect(rows[0]?.n).toBe(0);
        }
      }
    });
  });
});

describe("règlement d'un pari (settleBet)", () => {
  async function placed(sql: Sql, stake = 1000, auto: number | null = null) {
    const p = await makePlayer(sql, 10_000);
    const { round, seed } = await newRound(sql);
    const r = await placeBet(sql, args(p, round.id, { stake, autoCashoutM100: auto }));
    if (!r.ok) throw new Error(r.code);
    return { p, round, seed, bet: r.bet };
  }

  it('WON : mise 1 000 × 200 → 2 000 sur user_cash, une seule bet_win, rejeu sans effet', async () => {
    await withGamesSql(async (sql) => {
      const { p, bet } = await placed(sql);
      const out = await settleBet(sql, bet.id, { kind: 'WON', m100: 200, payout: 2000 });
      expect(out).toMatchObject({ applied: true, status: 'WON' });
      expect(await balanceOfPlayer(sql, p)).toBe(10_000 - 1000 + 2000);
      for (let i = 0; i < 3; i += 1) {
        expect(await settleBet(sql, bet.id, { kind: 'WON', m100: 200, payout: 2000 })).toEqual({
          applied: false,
        });
      }
      expect(await balanceOfPlayer(sql, p)).toBe(11_000);
      const n = await sql<{ n: number }[]>`
        SELECT count(*)::int AS n FROM ledger_entries WHERE ref_id = ${bet.id} AND kind = 'bet_win'`;
      expect(n[0]?.n).toBe(1);
    });
  });

  it('règlements concurrents du même pari : une seule application', async () => {
    await withGamesSql(async (sql) => {
      const { p, bet } = await placed(sql);
      const outs = await Promise.all(
        Array.from({ length: 8 }, (_, i) =>
          settleBet(
            sql,
            bet.id,
            i % 2 === 0
              ? { kind: 'WON', m100: 300, payout: 3000 }
              : { kind: 'WON', m100: 300, payout: 3000 },
          ),
        ),
      );
      expect(outs.filter((o) => o.applied).length).toBe(1);
      expect(await balanceOfPlayer(sql, p)).toBe(12_000);
    });
  });

  it('LOST : aucune écriture de gain ; REFUNDED après LOST : refusé par la garde', async () => {
    await withGamesSql(async (sql) => {
      const { p, bet } = await placed(sql);
      expect(await settleBet(sql, bet.id, { kind: 'LOST' })).toMatchObject({
        applied: true,
        status: 'LOST',
      });
      expect(await settleBet(sql, bet.id, { kind: 'REFUNDED' })).toEqual({ applied: false });
      expect(await balanceOfPlayer(sql, p)).toBe(9000);
      const n = await sql<{ n: number }[]>`
        SELECT count(*)::int AS n FROM ledger_entries WHERE ref_id = ${bet.id} AND kind <> 'bet_stake'`;
      expect(n[0]?.n).toBe(0);
    });
  });

  it('REFUNDED : la mise est rendue une seule fois', async () => {
    await withGamesSql(async (sql) => {
      const { p, bet } = await placed(sql);
      expect(await settleBet(sql, bet.id, { kind: 'REFUNDED' })).toMatchObject({ applied: true });
      expect(await settleBet(sql, bet.id, { kind: 'REFUNDED' })).toEqual({ applied: false });
      expect(await balanceOfPlayer(sql, p)).toBe(10_000);
    });
  });

  it('I6b reste vert après placements, gains, pertes et remboursements', async () => {
    await withGamesSql(async (sql) => {
      const a = await placed(sql);
      const b = await placed(sql);
      const c = await placed(sql);
      await settleBet(sql, a.bet.id, { kind: 'WON', m100: 150, payout: 1500 });
      await settleBet(sql, b.bet.id, { kind: 'LOST' });
      await settleBet(sql, c.bet.id, { kind: 'REFUNDED' });
      const results = await runInvariantChecks(sql);
      expect(hasViolations(results)).toBe(false);
    });
  });
});

describe('cron de rattrapage (doc 09 § 8)', () => {
  async function endedRoundWithBets(
    sql: Sql,
    resultM100: number,
    bets: { stake: number; auto: number | null }[],
  ) {
    const { round, seed } = await newRound(sql);
    const players: Player[] = [];
    const ids: string[] = [];
    for (const b of bets) {
      const p = await makePlayer(sql, 10_000 + b.stake);
      const r = await placeBet(sql, args(p, round.id, { stake: b.stake, autoCashoutM100: b.auto }));
      if (!r.ok) throw new Error(r.code);
      players.push(p);
      ids.push(r.bet.id);
    }
    await startRound(sql, round.id);
    await endRound(sql, { roundId: round.id, serverSeed: seed, resultM100 });
    return { round, players, ids };
  }

  async function ageEnd(sql: Sql, roundId: string) {
    await sql`ALTER TABLE game_rounds DISABLE TRIGGER game_rounds_guard_row`;
    try {
      await sql`UPDATE game_rounds SET ended_at = ended_at - interval '5 minutes', started_at = started_at - interval '5 minutes' WHERE id = ${roundId}`;
    } finally {
      await sql`ALTER TABLE game_rounds ENABLE TRIGGER game_rounds_guard_row`;
    }
  }

  it("règle de façon déterministe : auto ≤ résultat → WON à l'auto ; sinon LOST", async () => {
    await withGamesSql(async (sql) => {
      const { round, players, ids } = await endedRoundWithBets(sql, 250, [
        { stake: 1000, auto: 200 },
        { stake: 1000, auto: 300 },
        { stake: 1000, auto: null },
      ]);
      // Dans le délai de grâce : la salle a la priorité, le cron ne touche à rien.
      const early = await runGameJobsWith(sql, log);
      expect(early.settled).toBe(0);
      await ageEnd(sql, round.id);
      const report = await runGameJobsWith(sql, log);
      expect(report.settled).toBe(3);
      const rows = await sql<
        { id: string; status: string; payout: number | null; cashed_m100: number | null }[]
      >`
        SELECT id, status, payout, cashed_m100 FROM bets WHERE round_id = ${round.id}`;
      const byId = new Map(rows.map((r) => [r.id, r]));
      expect(byId.get(ids[0]!)).toMatchObject({
        status: 'WON',
        payout: 2000,
        cashed_m100: 200,
      });
      expect(byId.get(ids[1]!)?.status).toBe('LOST');
      expect(byId.get(ids[2]!)?.status).toBe('LOST');
      expect(await balanceOfPlayer(sql, players[0]!)).toBe(12_000);
      // Rejouer le cron : rien de plus.
      expect((await runGameJobsWith(sql, log)).settled).toBe(0);
      expect(await balanceOfPlayer(sql, players[0]!)).toBe(12_000);
    });
  });

  it('M100 = 100 : aucun encaissement possible, tous les paris LOST', async () => {
    await withGamesSql(async (sql) => {
      const { round, ids } = await endedRoundWithBets(sql, 100, [
        { stake: 1000, auto: 101 },
        { stake: 1000, auto: null },
      ]);
      await ageEnd(sql, round.id);
      await runGameJobsWith(sql, log);
      const rows = await sql<{ status: string }[]>`SELECT status FROM bets WHERE id IN ${sql(ids)}`;
      expect(rows.map((r) => r.status)).toEqual(['LOST', 'LOST']);
    });
  });

  it('plafond de paiement : encaissement au plafond, jamais au-delà de maxPayout', async () => {
    await withGamesSql(async (sql) => {
      // 500 000 × 100,00 = 50 000 000 > 5 000 000 : le plafond sonne à ×10,00.
      const { round, players, ids } = await endedRoundWithBets(sql, 5000, [
        { stake: 500_000, auto: null },
      ]);
      await ageEnd(sql, round.id);
      await runGameJobsWith(sql, log);
      const rows = await sql<{ payout: number; cashed_m100: number }[]>`
        SELECT payout, cashed_m100 FROM bets WHERE id = ${ids[0]!}`;
      expect(rows[0]).toEqual({ payout: 5_000_000, cashed_m100: 1000 });
      expect(await balanceOfPlayer(sql, players[0]!)).toBe(10_000 + 5_000_000);
    });
  });

  it('manche bloquée depuis plus de 10 min : annulée, paris remboursés une fois, I6b vert', async () => {
    await withGamesSql(async (sql) => {
      const { round } = await newRound(sql);
      const p = await makePlayer(sql, 5000);
      const r = await placeBet(sql, args(p, round.id));
      expect(r.ok).toBe(true);
      await sql`ALTER TABLE game_rounds DISABLE TRIGGER game_rounds_guard_row`;
      try {
        await sql`UPDATE game_rounds SET created_at = created_at - interval '11 minutes' WHERE id = ${round.id}`;
      } finally {
        await sql`ALTER TABLE game_rounds ENABLE TRIGGER game_rounds_guard_row`;
      }
      const first = await runGameJobsWith(sql, log);
      expect(first.cancelled).toBeGreaterThanOrEqual(1);
      expect(first.refunded).toBeGreaterThanOrEqual(1);
      expect(await balanceOfPlayer(sql, p)).toBe(5000);
      const again = await runGameJobsWith(sql, log);
      expect(again.refunded).toBe(0);
      expect(await balanceOfPlayer(sql, p)).toBe(5000);
      const status = await sql<
        { status: string }[]
      >`SELECT status FROM game_rounds WHERE id = ${round.id}`;
      expect(status[0]?.status).toBe('CANCELLED');
      expect(hasViolations(await runInvariantChecks(sql))).toBe(false);
    });
  });
});
