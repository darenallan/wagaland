import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  parseCoinflipConfig,
  parseDiceConfig,
  parseMinesConfig,
  parseWheelConfig,
} from '@vinbet/shared/games/crash';
import type { Sql } from '../src/lib/db.ts';
import { getSystemAccounts } from '../src/modules/wallet/accounts.ts';
import { betStakeEntry, depositEntry } from '../src/modules/wallet/operations.ts';
import { postEntry } from '../src/modules/wallet/post-entry.ts';
import { createTestUser, uid } from './ledger-helpers.ts';
import { withGamesSql } from './games-helpers.ts';

const HEX = 'a'.repeat(64);
const players: string[] = [];

async function failure(p: Promise<unknown>): Promise<string> {
  const err = await p.then(
    () => null,
    (e: unknown) => e as { message: string },
  );
  expect(err, 'la requête aurait dû échouer').not.toBeNull();
  return err?.message ?? '';
}

async function gameId(sql: Sql, slug: string): Promise<string> {
  const rows = await sql<{ id: string }[]>`SELECT id FROM games WHERE slug = ${slug}`;
  return rows[0]?.id ?? '';
}

async function player(sql: Sql) {
  const { id, accounts } = await createTestUser(sql);
  players.push(id);
  await sql`UPDATE users SET status = 'ACTIVE', first_name = 'Test', last_name = 'Joueur' WHERE id = ${id}`;
  const ctx = { user: accounts, system: await getSystemAccounts(sql) };
  await sql.begin((tx) => postEntry(tx, depositEntry(ctx, uid(), 100_000)));
  return { id, ctx };
}

async function seed(sql: Sql, userId: string, index = 1, status = 'ACTIVE') {
  const rows = await sql<{ id: string }[]>`
    INSERT INTO game_seeds (user_id, seed_index, commitment, client_seed, status, revealed_seed, revealed_at)
    VALUES (${userId}, ${index}, ${HEX}, 'client_1', ${status},
            ${status === 'REVEALED' ? HEX : null}, ${status === 'REVEALED' ? sql`now()` : null})
    RETURNING id`;
  return rows[0]?.id ?? '';
}

type Ctx = Awaited<ReturnType<typeof player>>['ctx'];

interface BetOpts {
  seedId?: string | null;
  nonce?: number | null;
  clientSeed?: string | null;
  params?: object | null;
  config?: object | null;
  roundId?: string | null;
}

/** Insère un pari instantané PLACED (mise écrite par postEntry). */
async function bet(
  sql: Sql,
  userId: string,
  ctx: Ctx,
  slug: string,
  seedId: string,
  o: BetOpts = {},
) {
  const betId = uid();
  const entry = await sql.begin((tx) => postEntry(tx, betStakeEntry(ctx, betId, 1_000)));
  const rows = await sql<{ id: string }[]>`
    INSERT INTO bets (id, user_id, game_id, round_id, client_ref, stake, stake_entry_id,
                      seed_id, seed_nonce, client_seed, params, config)
    VALUES (${betId}, ${userId}, ${await gameId(sql, slug)}, ${o.roundId ?? null}, ${uid()}, 1000, ${entry.entryId},
            ${'seedId' in o ? o.seedId! : seedId}, ${'nonce' in o ? o.nonce! : 1},
            ${'clientSeed' in o ? o.clientSeed! : 'client_1'},
            ${sql.json('params' in o ? (o.params as never) : ({ side: 'pile' } as never))},
            ${sql.json('config' in o ? (o.config as never) : ({ winM100: 194 } as never))})
    RETURNING id`;
  return rows[0]?.id ?? '';
}

afterAll(async () => {
  // Les paris de test restés PLACED ne doivent pas être repris par les tâches de nettoyage des autres tests.
  await withGamesSql(async (sql) => {
    await sql`UPDATE bets SET status = 'LOST', settled_at = now() WHERE user_id = ANY(${players}::uuid[]) AND status = 'PLACED'`;
  });
});

describe('migration des jeux instantanés (doc 04 § 2 septies)', () => {
  let configs: Record<string, Record<string, unknown>>;
  beforeAll(async () => {
    configs = await withGamesSql(async (sql) => {
      const rows = await sql<{ slug: string; config: Record<string, unknown> }[]>`
        SELECT slug, config FROM games`;
      return Object.fromEntries(rows.map((r) => [r.slug, r.config]));
    });
  });

  it('33. les 4 jeux ont une configuration valide pour leur schéma (RTP exact)', () => {
    expect(parseCoinflipConfig(configs['pile-ou-face'])).not.toBeNull();
    expect(parseDiceConfig(configs['des-duel'])).not.toBeNull();
    expect(parseWheelConfig(configs['la-roue'])).not.toBeNull();
    expect(parseMinesConfig(configs['chasse-au-tresor'])).not.toBeNull();
    const wheel = configs['la-roue']?.segments as number[];
    expect(wheel).toHaveLength(50);
    expect(wheel.reduce((a, b) => a + b, 0)).toBe(4850);
  });

  it('34. game_seeds : paire active unique, index unique, formats, nonce, révélation complète', async () => {
    await withGamesSql(async (sql) => {
      const { id } = await player(sql);
      await seed(sql, id, 1);
      // Deux ACTIVE, ou un index en double : refusé.
      expect(await failure(seed(sql, id, 2))).toMatch(/game_seeds_one_active/);
      expect(await failure(seed(sql, id, 1, 'REVEALED'))).toMatch(/game_seeds_index_key/);
      expect(
        await failure(
          sql`INSERT INTO game_seeds (user_id, seed_index, commitment, client_seed, status, revealed_seed, revealed_at)
              VALUES (${id}, 2, ${HEX}, 'client_1', 'REVEALED', ${HEX}, now())
              ON CONFLICT DO NOTHING`.then(
            () =>
              sql`UPDATE game_seeds SET client_seed = 'espace interdit' WHERE user_id = ${id} AND status = 'ACTIVE'`,
          ),
        ),
      ).toMatch(/game_seeds_client_seed_fmt/);
      expect(
        await failure(
          sql`UPDATE game_seeds SET next_nonce = 0 WHERE user_id = ${id} AND status = 'ACTIVE'`,
        ),
      ).toBeTruthy();
      // REVEALED sans graine révélée : refusé.
      const other = await player(sql);
      expect(
        await failure(
          sql`INSERT INTO game_seeds (user_id, seed_index, commitment, client_seed, status)
              VALUES (${other.id}, 1, ${HEX}, 'client_1', 'REVEALED')`,
        ),
      ).toMatch(/game_seeds_revealed_complete/);
      expect(
        await failure(
          sql`INSERT INTO game_seeds (user_id, seed_index, commitment, client_seed)
              VALUES (${other.id}, 0, ${HEX}, 'client_1')`,
        ),
      ).toMatch(/game_seeds_index_pos/);
      expect(
        await failure(
          sql`INSERT INTO game_seeds (user_id, seed_index, commitment, client_seed)
              VALUES (${other.id}, 1, ${'XYZ'}, 'client_1')`,
        ),
      ).toMatch(/game_seeds_commitment_fmt/);
    });
  });

  it('34 bis. game_seeds_guard : ni DELETE ni TRUNCATE, colonnes immuables, nonce croissant, REVEALED figé', async () => {
    await withGamesSql(async (sql) => {
      const { id } = await player(sql);
      const seedId = await seed(sql, id, 1);
      expect(await failure(sql`DELETE FROM game_seeds WHERE id = ${seedId}`)).toMatch(/interdit/);
      expect(await failure(sql`TRUNCATE game_seeds CASCADE`)).toMatch(/interdit|truncate/i);
      for (const set of [
        sql`commitment = ${'b'.repeat(64)}`,
        sql`seed_index = 9`,
        sql`key_version = 2`,
        sql`created_at = now() + interval '1 day'`,
      ]) {
        expect(await failure(sql`UPDATE game_seeds SET ${set} WHERE id = ${seedId}`)).toMatch(
          /immuable/,
        );
      }
      await sql`UPDATE game_seeds SET next_nonce = 5 WHERE id = ${seedId}`;
      expect(await failure(sql`UPDATE game_seeds SET next_nonce = 4 WHERE id = ${seedId}`)).toMatch(
        /nonce/,
      );
      await sql`UPDATE game_seeds SET client_seed = 'autre' WHERE id = ${seedId}`;
      await sql`UPDATE game_seeds SET status = 'REVEALED', revealed_seed = ${HEX}, revealed_at = now() WHERE id = ${seedId}`;
      expect(
        await failure(sql`UPDATE game_seeds SET client_seed = 'x' WHERE id = ${seedId}`),
      ).toMatch(/figée/);
      expect(
        await failure(
          sql`UPDATE game_seeds SET status = 'ACTIVE', revealed_seed = NULL, revealed_at = NULL WHERE id = ${seedId}`,
        ),
      ).toMatch(/figée/);
    });
  });

  it('35. paris instantanés : nonce unique, une partie ouverte, cohérence graine/manche', async () => {
    await withGamesSql(async (sql) => {
      const { id, ctx } = await player(sql);
      const seedId = await seed(sql, id, 1);
      const first = await bet(sql, id, ctx, 'pile-ou-face', seedId, { nonce: 1 });
      expect(first).not.toBe('');
      // Même (seed, nonce) : refusé.
      expect(
        await failure(
          bet(sql, id, ctx, 'des-duel', seedId, { nonce: 1, params: {}, config: { winM100: 193 } }),
        ),
      ).toMatch(/bets_seed_nonce_key/);
      // Deux PLACED pour le même jeu : refusé ; un autre jeu : accepté.
      expect(await failure(bet(sql, id, ctx, 'pile-ou-face', seedId, { nonce: 2 }))).toMatch(
        /bets_one_open_instant/,
      );
      expect(
        await bet(sql, id, ctx, 'des-duel', seedId, {
          nonce: 2,
          params: {},
          config: { winM100: 193 },
        }),
      ).not.toBe('');
      // Colonnes d'instantané incomplètes : refusé.
      for (const o of [
        { nonce: null },
        { clientSeed: null },
        { params: null },
        { config: null },
        { nonce: 0 },
        { clientSeed: 'mauvais seed!' },
      ] satisfies BetOpts[]) {
        expect(await failure(bet(sql, id, ctx, 'la-roue', seedId, o))).toMatch(
          /bets_instant_complete|bets_client_seed_fmt|null value|violates/,
        );
      }
      // Sans graine et sans manche : refusé (round_id NULL exige seed_id).
      expect(
        await failure(
          bet(sql, id, ctx, 'la-roue', seedId, {
            seedId: null,
            nonce: null,
            clientSeed: null,
            params: null,
            config: null,
          }),
        ),
      ).toMatch(/bets_instant_complete/);
    });
  });

  it('36. bets_guard : colonnes d’instantané immuables, result/touched_at modifiables tant que PLACED', async () => {
    await withGamesSql(async (sql) => {
      const { id, ctx } = await player(sql);
      const seedId = await seed(sql, id, 1);
      const betId = await bet(sql, id, ctx, 'pile-ou-face', seedId);
      for (const set of [
        sql`seed_nonce = 99`,
        sql`client_seed = 'autre'`,
        sql`params = ${sql.json({ side: 'face' })}`,
        sql`config = ${sql.json({ winM100: 199 })}`,
      ]) {
        expect(await failure(sql`UPDATE bets SET ${set} WHERE id = ${betId}`)).toMatch(/immuable/);
      }
      await sql`UPDATE bets SET result = ${sql.json({ picks: [3] })}, touched_at = now() + interval '1 minute' WHERE id = ${betId}`;
      expect(
        await failure(
          sql`UPDATE bets SET touched_at = now() - interval '1 hour' WHERE id = ${betId}`,
        ),
      ).toMatch(/touched_at/);
      await sql`UPDATE bets SET status = 'LOST', settled_at = now() WHERE id = ${betId}`;
      expect(
        await failure(sql`UPDATE bets SET result = ${sql.json({ picks: [] })} WHERE id = ${betId}`),
      ).toMatch(/figé/);
    });
  });

  it('37. les paris d’Envol (L6) gardent seed_id et colonnes d’instantané à NULL', async () => {
    await withGamesSql(async (sql) => {
      const rows = await sql<{ n: number }[]>`
        SELECT count(*)::int AS n FROM bets b JOIN games g ON g.id = b.game_id
         WHERE g.slug = 'envol'
           AND (b.seed_id IS NOT NULL OR b.seed_nonce IS NOT NULL OR b.client_seed IS NOT NULL
                OR b.params IS NOT NULL OR b.config IS NOT NULL)`;
      expect(rows[0]?.n).toBe(0);
    });
  });
});
