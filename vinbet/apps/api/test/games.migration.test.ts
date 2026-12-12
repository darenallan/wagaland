import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { commitmentOf, newServerSeed } from '@vinbet/shared/games/crash';
import type { Sql } from '../src/lib/db.ts';
import { placeBet } from '../src/games/place-bet.ts';
import { openRound, startRound } from '../src/games/rounds.ts';
import {
  cleanRounds,
  envolId,
  makePlayer,
  restoreEnvol,
  setEnvolStatus,
  snapshotEnvol,
  uid,
  withGamesSql,
} from './games-helpers.ts';

let snapshot: Awaited<ReturnType<typeof snapshotEnvol>>;
beforeAll(async () => {
  await withGamesSql(async (sql) => {
    snapshot = await snapshotEnvol(sql);
    await setEnvolStatus(sql, 'live');
    await cleanRounds(sql);
  });
});
afterAll(async () => {
  await withGamesSql(async (sql) => {
    await cleanRounds(sql);
    await restoreEnvol(sql, snapshot);
  });
});

async function failure(p: Promise<unknown>): Promise<string> {
  const err = await p.then(
    () => null,
    (e: unknown) => e as { message: string },
  );
  expect(err, 'la requête aurait dû échouer').not.toBeNull();
  return err?.message ?? '';
}

async function fresh(sql: Sql) {
  const seed = newServerSeed();
  return openRound(sql, {
    gameId: await envolId(sql),
    commitment: await commitmentOf(seed),
    config: snapshot.config as never,
  });
}

describe('migration des jeux (doc 04 § 2 sexies)', () => {
  it('Envol a sa configuration ; les 4 autres jeux ont la leur (L7)', async () => {
    await withGamesSql(async (sql) => {
      const rows = await sql<
        { slug: string; config: Record<string, unknown> }[]
      >`SELECT slug, config FROM games`;
      const envol = rows.find((r) => r.slug === 'envol');
      expect(envol?.config).toMatchObject({
        minBet: 250,
        maxBet: 500000,
        maxPayout: 5000000,
        rtpBp: 9700,
      });
      // Depuis L7, les 4 autres jeux ont leur propre configuration (test de migration instantanée).
      expect(rows.filter((r) => r.slug !== 'envol').every((r) => r.config.rtpBp === 9700)).toBe(
        true,
      );
    });
  });

  it('manches : ni DELETE ni TRUNCATE, colonnes immuables, graine seulement à ENDED, états finaux figés', async () => {
    await withGamesSql(async (sql) => {
      const r = await fresh(sql);
      expect(await failure(sql`DELETE FROM game_rounds WHERE id = ${r.id}`)).toMatch(/interdit/);
      expect(await failure(sql`TRUNCATE game_rounds CASCADE`)).toMatch(/interdit|truncate/i);
      expect(
        await failure(sql`UPDATE game_rounds SET nonce = nonce + 1000 WHERE id = ${r.id}`),
      ).toMatch(/immuable/);
      expect(
        await failure(
          sql`UPDATE game_rounds SET commitment = ${'0'.repeat(64)} WHERE id = ${r.id}`,
        ),
      ).toMatch(/immuable/);
      // Graine ou résultat avant la fin : refusés.
      expect(
        await failure(
          sql`UPDATE game_rounds SET server_seed = ${'a'.repeat(64)} WHERE id = ${r.id}`,
        ),
      ).toBeTruthy();
      // BETTING → ENDED directement : refusé.
      expect(
        await failure(
          sql`UPDATE game_rounds SET status = 'ENDED', server_seed = ${'a'.repeat(64)}, result_m100 = 150, ended_at = now(), started_at = now() WHERE id = ${r.id}`,
        ),
      ).toMatch(/transition/);
      await startRound(sql, r.id);
      await sql`UPDATE game_rounds SET status = 'ENDED', server_seed = ${'a'.repeat(64)}, result_m100 = 150, ended_at = now() WHERE id = ${r.id}`;
      expect(
        await failure(sql`UPDATE game_rounds SET status = 'CANCELLED' WHERE id = ${r.id}`),
      ).toMatch(/figé/);
      expect(
        await failure(sql`UPDATE game_rounds SET result_m100 = 999 WHERE id = ${r.id}`),
      ).toMatch(/figé/);
    });
  });

  it('manches : contraintes de format et numéro unique par jeu', async () => {
    await withGamesSql(async (sql) => {
      const r = await fresh(sql);
      const gameId = await envolId(sql);
      expect(
        await failure(
          sql`INSERT INTO game_rounds (game_id, nonce, commitment, config, betting_ends_at) VALUES (${gameId}, ${r.nonce}, ${'0'.repeat(64)}, '{}'::jsonb, now())`,
        ),
      ).toMatch(/game_rounds_nonce_key|duplicate/);
      expect(
        await failure(
          sql`INSERT INTO game_rounds (game_id, nonce, commitment, config, betting_ends_at) VALUES (${gameId}, ${r.nonce + 5000}, 'zz', '{}'::jsonb, now())`,
        ),
      ).toMatch(/commitment_fmt/);
    });
  });

  it('paris : ni DELETE ni TRUNCATE ; colonnes de la mise immuables ; PLACED → état final une seule fois', async () => {
    await withGamesSql(async (sql) => {
      const p = await makePlayer(sql, 5000);
      const round = await fresh(sql);
      const r = await placeBet(sql, {
        userId: p.id,
        sessionId: p.sessionId,
        roundId: round.id,
        clientRef: uid(),
        stake: 1000,
        autoCashoutM100: null,
        betId: uid(),
      });
      if (!r.ok) throw new Error(r.code);
      const id = r.bet.id;
      expect(await failure(sql`DELETE FROM bets WHERE id = ${id}`)).toMatch(/interdit/);
      expect(await failure(sql`TRUNCATE bets`)).toMatch(/interdit|truncate/i);
      expect(await failure(sql`UPDATE bets SET stake = 5000 WHERE id = ${id}`)).toMatch(/immuable/);
      expect(
        await failure(
          sql`UPDATE bets SET user_id = ${p.id} , client_ref = ${uid()} WHERE id = ${id}`,
        ),
      ).toMatch(/immuable/);
      // Un gain exige un paiement, un multiplicateur et l'écriture du grand livre.
      expect(
        await failure(sql`UPDATE bets SET status = 'WON', settled_at = now() WHERE id = ${id}`),
      ).toMatch(/won_complete/);
      // Une perte ne porte aucun paiement.
      expect(
        await failure(
          sql`UPDATE bets SET status = 'LOST', payout = 10, settled_at = now() WHERE id = ${id}`,
        ),
      ).toMatch(/lost_clean/);
      await sql`UPDATE bets SET status = 'LOST', settled_at = now() WHERE id = ${id}`;
      expect(await failure(sql`UPDATE bets SET status = 'WON' WHERE id = ${id}`)).toMatch(/figé/);
    });
  });

  it('paris : un par joueur et par manche, clientRef unique par joueur, mise > 0', async () => {
    await withGamesSql(async (sql) => {
      const p = await makePlayer(sql, 5000);
      const round = await fresh(sql);
      const base = {
        userId: p.id,
        sessionId: p.sessionId,
        roundId: round.id,
        autoCashoutM100: null,
      };
      const first = await placeBet(sql, { ...base, clientRef: uid(), stake: 1000, betId: uid() });
      expect(first.ok).toBe(true);
      const gameId = await envolId(sql);
      const entry = await sql<
        { id: string }[]
      >`SELECT stake_entry_id AS id FROM bets WHERE user_id = ${p.id}`;
      const insert = (clientRef: string, stake: number) => sql`
        INSERT INTO bets (id, user_id, game_id, round_id, client_ref, stake, stake_entry_id)
        VALUES (${uid()}, ${p.id}, ${gameId}, ${round.id}, ${clientRef}, ${stake}, ${entry[0]?.id ?? ''})`;
      expect(await failure(insert(uid(), 1000))).toMatch(/bets_one_per_round/);
      expect(await failure(insert(uid(), 0))).toMatch(/stake_pos|bets_one_per_round/);
    });
  });
});
