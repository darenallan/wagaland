import { commitmentOf, deriveServerSeed, newClientSeed } from '@vinbet/shared/games/crash';
import type { RotateSeedResult, SeedInfo } from '@vinbet/shared/schemas';
import type { Env } from '../env.ts';
import type { Queryable, Sql, Tx } from '../lib/db.ts';
import { AppError } from '../lib/errors.ts';
import type { Logger } from '../lib/logger.ts';

/**
 * Paire de graines d'un joueur (doc 09 § 14.1).
 *
 * La graine serveur d'une paire est DÉRIVÉE de `GAME_SEED_KEY` (HMAC) : jamais écrite en base avant sa révélation
 * (rotation), jamais journalisée, jamais renvoyée tant que la paire est active. Seul l'engagement (`commitment`)
 * est stocké et publié.
 */

export interface SeedPair {
  readonly id: string;
  readonly userId: string;
  readonly index: number;
  readonly commitment: string;
  readonly clientSeed: string;
  readonly nextNonce: number;
}

interface SeedRow {
  id: string;
  user_id: string;
  seed_index: number;
  commitment: string;
  client_seed: string;
  next_nonce: number;
}

const toPair = (r: SeedRow): SeedPair => ({
  id: r.id,
  userId: r.user_id,
  index: r.seed_index,
  commitment: r.commitment,
  clientSeed: r.client_seed,
  nextNonce: r.next_nonce,
});

/** Clé maître des graines : absente ou trop courte → jeux instantanés indisponibles (jamais de repli). */
export function seedKey(env: Pick<Env, 'GAME_SEED_KEY'>, log?: Logger): string {
  const key = env.GAME_SEED_KEY;
  if (key === undefined || key.length < 32) {
    log?.error('seed.key_missing', {});
    throw new AppError('game_unavailable');
  }
  return key;
}

/** Graine serveur d'une paire (hex), pour le tirage ou la révélation. */
export function serverSeedOf(
  env: Pick<Env, 'GAME_SEED_KEY'>,
  userId: string,
  index: number,
  log?: Logger,
): Promise<string> {
  return deriveServerSeed(seedKey(env, log), userId, index);
}

/**
 * Paire ACTIVE du joueur, créée si elle n'existe pas. Dans une transaction : la ligne est verrouillée
 * (`FOR UPDATE`) — placements, changement de graine client et rotation du même joueur se sérialisent.
 */
export async function lockActiveSeed(
  tx: Tx,
  env: Pick<Env, 'GAME_SEED_KEY'>,
  userId: string,
  log?: Logger,
): Promise<SeedPair> {
  const select = () => tx<SeedRow[]>`
    SELECT id, user_id, seed_index, commitment, client_seed, next_nonce
      FROM game_seeds WHERE user_id = ${userId} AND status = 'ACTIVE' FOR UPDATE`;
  const found = (await select())[0];
  if (found) return toPair(found);

  const last = await tx<{ n: number }[]>`
    SELECT COALESCE(max(seed_index), 0)::int AS n FROM game_seeds WHERE user_id = ${userId}`;
  const index = (last[0]?.n ?? 0) + 1;
  const commitment = await commitmentOf(await serverSeedOf(env, userId, index, log));
  // Deux créations concurrentes : l'une insère, l'autre ne fait rien puis relit la paire de l'autre.
  await tx`
    INSERT INTO game_seeds (user_id, seed_index, commitment, client_seed)
    VALUES (${userId}, ${index}, ${commitment}, ${newClientSeed()})
    ON CONFLICT DO NOTHING`;
  const created = (await select())[0];
  if (!created) throw new Error('seed_not_created');
  return toPair(created);
}

async function hasOpenBet(q: Queryable, seedId: string): Promise<boolean> {
  const rows = await q<{ one: number }[]>`
    SELECT 1 AS one FROM bets WHERE seed_id = ${seedId} AND status = 'PLACED' LIMIT 1`;
  return rows.length > 0;
}

async function infoOf(q: Queryable, pair: SeedPair): Promise<SeedInfo> {
  return {
    index: pair.index,
    commitment: pair.commitment,
    clientSeed: pair.clientSeed,
    nextNonce: pair.nextNonce,
    hasOpenBet: await hasOpenBet(q, pair.id),
  };
}

/** `GET /api/seeds/current` : crée la paire à la première lecture. */
export function currentSeed(sql: Sql, env: Env, userId: string, log?: Logger): Promise<SeedInfo> {
  return sql.begin(async (tx) => infoOf(tx, await lockActiveSeed(tx, env, userId, log)));
}

/** `PUT /api/seeds/client-seed` : la graine client en vigueur change ; le nonce ne bouge pas. */
export function setClientSeed(
  sql: Sql,
  env: Env,
  userId: string,
  clientSeed: string,
  log?: Logger,
): Promise<SeedInfo> {
  return sql.begin(async (tx) => {
    const pair = await lockActiveSeed(tx, env, userId, log);
    await tx`UPDATE game_seeds SET client_seed = ${clientSeed} WHERE id = ${pair.id}`;
    return infoOf(tx, { ...pair, clientSeed });
  });
}

interface RevealedRow {
  seed_index: number;
  commitment: string;
  client_seed: string;
  revealed_seed: string;
}

async function betsOf(q: Queryable, seedId: string): Promise<number> {
  const rows = await q<{ n: number }[]>`
    SELECT count(*)::int AS n FROM bets WHERE seed_id = ${seedId}`;
  return rows[0]?.n ?? 0;
}

/**
 * `POST /api/seeds/rotate` : révèle la graine de la paire active et en ouvre une nouvelle (nonce repart à 1 pour
 * la NOUVELLE paire ; un nonce n'est jamais réutilisé dans une même paire). Refusée tant qu'une partie `mines`
 * est ouverte (`seed_in_use`). Idempotente par `Idempotency-Key` : un rejeu renvoie la même réponse.
 */
export function rotateSeed(
  sql: Sql,
  env: Env,
  userId: string,
  key: string,
  clientSeed: string | undefined,
  log?: Logger,
): Promise<RotateSeedResult> {
  return sql.begin(async (tx) => {
    // Verrou de la paire active AVANT la recherche d'un rejeu : deux rotations concurrentes se sérialisent.
    const pair = await lockActiveSeed(tx, env, userId, log);

    const replay = await tx<(RevealedRow & { id: string })[]>`
      SELECT id, seed_index, commitment, client_seed, revealed_seed
        FROM game_seeds
       WHERE user_id = ${userId} AND rotation_key = ${key} AND status = 'REVEALED'`;
    const done = replay[0];
    if (done) {
      return {
        revealed: {
          index: done.seed_index,
          serverSeed: done.revealed_seed,
          commitment: done.commitment,
          clientSeed: done.client_seed,
          bets: await betsOf(tx, done.id),
        },
        current: await infoOf(tx, pair),
      };
    }

    if (await hasOpenBet(tx, pair.id)) throw new AppError('seed_in_use');

    const serverSeed = await serverSeedOf(env, userId, pair.index, log);
    await tx`
      UPDATE game_seeds
         SET status = 'REVEALED', revealed_seed = ${serverSeed}, revealed_at = now(), rotation_key = ${key}
       WHERE id = ${pair.id}`;

    const nextIndex = pair.index + 1;
    const nextCommitment = await commitmentOf(await serverSeedOf(env, userId, nextIndex, log));
    const nextClientSeed = clientSeed ?? newClientSeed();
    await tx`
      INSERT INTO game_seeds (user_id, seed_index, commitment, client_seed)
      VALUES (${userId}, ${nextIndex}, ${nextCommitment}, ${nextClientSeed})`;
    log?.info('seed.rotated', { index: pair.index });

    return {
      revealed: {
        index: pair.index,
        serverSeed,
        commitment: pair.commitment,
        clientSeed: pair.clientSeed,
        bets: await betsOf(tx, pair.id),
      },
      current: {
        index: nextIndex,
        commitment: nextCommitment,
        clientSeed: nextClientSeed,
        nextNonce: 1,
        hasOpenBet: false,
      },
    };
  });
}
