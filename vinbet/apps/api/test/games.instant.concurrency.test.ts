import * as v from 'valibot';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  instantPayout,
  minesM100,
  parseMinesConfig,
  type MinesConfig,
} from '@vinbet/shared/games/crash';
import { Bet, OpenBet } from '@vinbet/shared/schemas';
import { getSystemAccounts, getUserAccounts } from '../src/modules/wallet/accounts.ts';
import { runInvariantChecks } from '../src/modules/wallet/invariants.ts';
import { betStakeEntry, betWinEntry } from '../src/modules/wallet/operations.ts';
import { postEntry } from '../src/modules/wallet/post-entry.ts';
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
  snapshotGames,
  uid,
  type GameSnapshot,
  type SeedInfoBody,
  type TestPlayer,
} from './instant-helpers.ts';
import { withGamesSql } from './games-helpers.ts';

let snapshot: GameSnapshot[];
let mines: MinesConfig;
beforeAll(async () => {
  await withGamesSql(async (sql) => {
    snapshot = await snapshotGames(sql);
    await setAllLive(sql);
  });
  const parsed = parseMinesConfig(snapshot.find((g) => g.slug === GAMES.mines)?.config);
  if (!parsed) throw new Error('config mines invalide');
  mines = parsed;
});
afterAll(async () => {
  await withGamesSql((sql) => restoreGames(sql, snapshot));
});
beforeEach(resetDb);

async function expectInvariants(): Promise<void> {
  await withSql(async (sql) => {
    const bad = (await runInvariantChecks(sql)).filter((r) => r.violations.length > 0);
    expect(bad).toEqual([]);
  });
}

async function nonces(p: TestPlayer): Promise<number[]> {
  return withSql(async (sql) => {
    const rows = await sql<{ seed_nonce: number }[]>`
      SELECT seed_nonce FROM bets WHERE user_id = ${p.userId} ORDER BY seed_nonce`;
    return rows.map((r) => r.seed_nonce);
  });
}

describe('concurrence des paris instantanés', () => {
  it('20 paris simultanés : nonces sans trou ni doublon, solde exact, invariants verts', async () => {
    const p = await player(BF_PHONE, 1_000_000);
    const slugs = [GAMES.coinflip, GAMES.dice, GAMES.wheel];
    const responses = await Promise.all(
      Array.from({ length: 20 }, (_, i) => {
        const slug = slugs[i % 3] ?? GAMES.dice;
        return placeBet(
          p,
          slug,
          slug === GAMES.coinflip ? { stake: 1000, side: 'pile' } : { stake: 1000 },
        );
      }),
    );
    expect(responses.map((r) => r.status)).toEqual(Array<number>(20).fill(201));
    const bets = await Promise.all(responses.map(async (r) => v.parse(Bet, await r.json())));
    expect(await nonces(p)).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
    const paid = bets.reduce((sum, b) => sum + (b.payout ?? 0), 0);
    expect(await cashOf(p.userId)).toBe(1_000_000 - 20_000 + paid);
    const seed = v.parse(
      v.object({ nextNonce: v.number() }),
      await (await read(p, '/api/seeds/current')).json(),
    );
    expect(seed.nextNonce).toBe(21);
    await expectInvariants();
  });

  it('la même Idempotency-Key en parallèle : un seul pari, un seul débit', async () => {
    const p = await player(BF_PHONE, 100_000);
    const key = uid();
    const responses = await Promise.all(
      Array.from({ length: 6 }, () => placeBet(p, GAMES.wheel, { stake: 2000 }, key)),
    );
    const statuses = responses.map((r) => r.status).sort();
    expect(statuses.filter((s) => s === 201)).toHaveLength(1);
    expect(statuses.filter((s) => s === 200)).toHaveLength(5);
    const bodies = await Promise.all(responses.map((r) => r.json()));
    expect(new Set(bodies.map((b) => (b as { id: string }).id)).size).toBe(1);
    expect(await nonces(p)).toEqual([1]);
    const bet = v.parse(Bet, bodies[0]);
    expect(await cashOf(p.userId)).toBe(100_000 - 2000 + (bet.payout ?? 0));
    await expectInvariants();
  });

  it('plus de paris que de solde : le solde ne devient jamais négatif, les refus sont propres', async () => {
    const p = await player(BF_PHONE, 3500);
    const responses = await Promise.all(
      Array.from({ length: 10 }, () => placeBet(p, GAMES.dice, { stake: 1000 })),
    );
    let paid = 0;
    let accepted = 0;
    for (const r of responses) {
      if (r.status === 201) {
        accepted += 1;
        paid += v.parse(Bet, await r.json()).payout ?? 0;
      } else {
        expect(r.status).toBe(422);
        expect(await errorCode(r)).toBe('insufficient_funds');
      }
    }
    expect(accepted).toBeGreaterThanOrEqual(3);
    const cash = await cashOf(p.userId);
    expect(cash).toBeGreaterThanOrEqual(0);
    expect(cash).toBe(3500 - accepted * 1000 + paid);
    // Les refus n'ont consommé aucun nonce.
    expect(await nonces(p)).toEqual(Array.from({ length: accepted }, (_, i) => i + 1));
    await expectInvariants();
  });

  it('parties de Chasse au trésor ouvertes en parallèle : une seule aboutit, un seul débit', async () => {
    const p = await player(BF_PHONE, 100_000);
    const responses = await Promise.all(
      Array.from({ length: 5 }, () => placeBet(p, GAMES.mines, { stake: 4000, mines: 3 })),
    );
    expect(responses.filter((r) => r.status === 201)).toHaveLength(1);
    for (const r of responses.filter((x) => x.status !== 201)) {
      expect(r.status).toBe(409);
      expect(await errorCode(r)).toBe('bet_in_progress');
    }
    expect(await cashOf(p.userId)).toBe(96_000);
    expect(await nonces(p)).toEqual([1]);
    await expectInvariants();
  });

  it('révélations et encaissement simultanés : état cohérent, un seul règlement', async () => {
    const p = await player(BF_PHONE, 100_000);
    const bet = v.parse(
      OpenBet,
      await (await placeBet(p, GAMES.mines, { stake: 5000, mines: 3 })).json(),
    );
    const minesAt = await layoutOfBet(p.userId, bet.seed, mines, 3);
    const safe = Array.from({ length: mines.cells }, (_, i) => i).filter(
      (i) => !minesAt.includes(i),
    );
    const base = `/api/games/${GAMES.mines}/bets/${bet.id}`;
    await act(p, `${base}/reveal`, { cell: safe[0] });
    const results = await Promise.all([
      act(p, `${base}/reveal`, { cell: safe[1] }),
      act(p, `${base}/reveal`, { cell: safe[1] }),
      act(p, `${base}/cashout`, {}),
      act(p, `${base}/cashout`, {}),
    ]);
    for (const r of results) expect([200, 409]).toContain(r.status);
    await withSql(async (sql) => {
      const rows = await sql<
        { status: string; payout: number | null; result: { picks: number[] } }[]
      >`
        SELECT status, payout, result FROM bets WHERE id = ${bet.id}`;
      const row = rows[0];
      expect(row?.status).toBe('WON');
      expect([1, 2]).toContain(row?.result.picks.length);
      expect(await cashOf(p.userId)).toBe(100_000 - 5000 + (row?.payout ?? 0));
      const wins = await sql<{ n: number }[]>`
        SELECT count(*)::int AS n FROM ledger_entries WHERE ref_type = 'bet' AND ref_id = ${bet.id} AND kind = 'bet_win'`;
      expect(wins[0]?.n).toBe(1);
      expect(row?.payout).toBe(
        instantPayout(5000, minesM100(25, 3, row?.result.picks.length ?? 0, 9700)),
      );
    });
    await expectInvariants();
  });

  it('rotation et pari simultanés : chaque pari reste lié à une paire cohérente', async () => {
    const p = await player(BF_PHONE, 100_000);
    const rotation = act(p, '/api/seeds/rotate', {}, uid());
    const bets = Array.from({ length: 5 }, () => placeBet(p, GAMES.wheel, { stake: 1000 }));
    const all = await Promise.all([rotation, ...bets]);
    expect(all.every((r) => r.status === 200 || r.status === 201)).toBe(true);
    await withSql(async (sql) => {
      const rows = await sql<{ seed_id: string; nonces: number[] }[]>`
        SELECT seed_id, array_agg(seed_nonce ORDER BY seed_nonce) AS nonces
          FROM bets WHERE user_id = ${p.userId} GROUP BY seed_id`;
      for (const r of rows) {
        expect(r.nonces).toEqual(Array.from({ length: r.nonces.length }, (_, i) => i + 1));
      }
      expect(rows.reduce((n, r) => n + r.nonces.length, 0)).toBe(5);
    });
    const cur = await (await read(p, '/api/seeds/current')).json<SeedInfoBody>();
    expect(cur.index).toBe(2);
  });
});

describe('invariant I6c', () => {
  it('détecte un gain qui ne correspond pas à ⌊mise × multiplicateur / 100⌋ (transaction annulée)', async () => {
    const p = await player(BF_PHONE, 50_000);
    const rollback = new Error('rollback voulu');
    let seen: string[] = [];
    await withSql(async (sql) => {
      await sql
        .begin(async (tx) => {
          const [game] = await tx<
            { id: string }[]
          >`SELECT id FROM games WHERE slug = ${GAMES.wheel}`;
          const [seed] = await tx<{ id: string }[]>`
            INSERT INTO game_seeds (user_id, seed_index, commitment, client_seed)
            VALUES (${p.userId}, 1, ${'a'.repeat(64)}, 'client_1') RETURNING id`;
          const ctx = {
            user: await getUserAccounts(tx, p.userId),
            system: await getSystemAccounts(tx),
          };
          const betId = uid();
          const stake = await postEntry(tx, betStakeEntry(ctx, betId, 1000));
          await tx`
            INSERT INTO bets (id, user_id, game_id, client_ref, stake, stake_entry_id, seed_id, seed_nonce,
                              client_seed, params, config, result)
            VALUES (${betId}, ${p.userId}, ${game?.id ?? ''}, ${uid()}, 1000, ${stake.entryId}, ${seed?.id ?? ''}, 1,
                    'client_1', ${tx.json({})}, ${tx.json({})}, ${tx.json({})})`;
          // Gain de 1 500 pour un multiplicateur de ×1,00 : incohérent.
          const win = await postEntry(tx, betWinEntry(ctx, betId, 1500));
          await tx`
            UPDATE bets SET status = 'WON', cashed_m100 = 100, payout = 1500, final_entry_id = ${win.entryId},
                            settled_at = now() WHERE id = ${betId}`;
          seen = (await runInvariantChecks(tx))
            .filter((r) => r.violations.length > 0)
            .map((r) => r.id);
          throw rollback;
        })
        .catch((e: unknown) => {
          if (e !== rollback) throw e;
        });
    });
    expect(seen).toContain('I6c');
  });
});
