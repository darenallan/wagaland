import { env } from 'cloudflare:workers';
import { expect } from 'vitest';
import {
  deriveServerSeed,
  drawerFor,
  minesLayout,
  type MinesConfig,
} from '@vinbet/shared/games/crash';
import type { Env } from '../src/env.ts';
import type { Sql } from '../src/lib/db.ts';
import { getSystemAccounts, getUserAccounts } from '../src/modules/wallet/accounts.ts';
import { depositEntry } from '../src/modules/wallet/operations.ts';
import { postEntry } from '../src/modules/wallet/post-entry.ts';
import { get, patch, post, signIn, withSql } from './helpers.ts';
import { uid } from './ledger-helpers.ts';

export { uid };

/** Slugs des 4 jeux instantanés (ils figurent dans la migration seed, pas dans le code du front). */
export const GAMES = {
  coinflip: 'pile-ou-face',
  dice: 'des-duel',
  wheel: 'la-roue',
  mines: 'chasse-au-tresor',
} as const;
export const SLUG_LIST = Object.values(GAMES);

export interface GameSnapshot {
  readonly slug: string;
  readonly status: string;
  readonly config: Record<string, unknown>;
}

/** Instantané des 4 jeux (statut et configuration), restitué par `UPDATE` (jamais de `DELETE`). */
export async function snapshotGames(sql: Sql): Promise<GameSnapshot[]> {
  return sql<GameSnapshot[]>`
    SELECT slug, status, config FROM games WHERE slug = ANY(${[...SLUG_LIST]})`;
}

export async function restoreGames(sql: Sql, snap: readonly GameSnapshot[]): Promise<void> {
  for (const g of snap) {
    await sql`UPDATE games SET status = ${g.status}, config = ${sql.json(g.config)} WHERE slug = ${g.slug}`;
  }
}

export async function setGame(
  sql: Sql,
  slug: string,
  patchValues: { status?: string; config?: Record<string, unknown> },
): Promise<void> {
  if (patchValues.status !== undefined) {
    await sql`UPDATE games SET status = ${patchValues.status} WHERE slug = ${slug}`;
  }
  if (patchValues.config !== undefined) {
    await sql`UPDATE games SET config = ${sql.json(patchValues.config)} WHERE slug = ${slug}`;
  }
}

export async function setAllLive(sql: Sql): Promise<void> {
  await sql`UPDATE games SET status = 'live' WHERE slug = ANY(${[...SLUG_LIST]})`;
}

export interface TestPlayer {
  readonly cookie: string;
  readonly userId: string;
  readonly ip: string;
}

let ipCounter = 10;
/** Joueur `ACTIVE` approvisionné (dépôt crédité par le grand livre). Une IP neuve par joueur. */
export async function player(phone: string, funds: number): Promise<TestPlayer> {
  const ip = `198.51.100.${String(ipCounter++ % 250)}`;
  const s = await signIn(phone, 'BF', { ip });
  const res = await patch(
    '/api/me',
    { firstName: 'Awa', lastName: 'Traoré' },
    { cookie: s.cookie, ip },
  );
  expect(res.status).toBe(200);
  if (funds > 0) await fund(s.userId, funds);
  return { cookie: s.cookie, userId: s.userId, ip };
}

export async function fund(userId: string, amount: number): Promise<void> {
  await withSql(async (sql) => {
    const ctx = { user: await getUserAccounts(sql, userId), system: await getSystemAccounts(sql) };
    await sql.begin((tx) => postEntry(tx, depositEntry(ctx, uid(), amount)));
  });
}

export async function cashOf(userId: string): Promise<number> {
  return withSql(async (sql) => {
    const rows = await sql<{ balance: number }[]>`
      SELECT balance FROM ledger_accounts WHERE user_id = ${userId} AND kind = 'user_cash'`;
    return rows[0]?.balance ?? Number.NaN;
  });
}

export async function placeBet(
  p: TestPlayer,
  slug: string,
  body: unknown,
  key: string = uid(),
  extra: Record<string, string> = {},
): Promise<Response> {
  return await post(`/api/games/${slug}/bets`, body, {
    cookie: p.cookie,
    ip: p.ip,
    headers: { 'Idempotency-Key': key, ...extra },
  });
}

export async function act(
  p: TestPlayer,
  path: string,
  body: unknown = {},
  key?: string,
): Promise<Response> {
  return await post(path, body, {
    cookie: p.cookie,
    ip: p.ip,
    ...(key === undefined ? {} : { headers: { 'Idempotency-Key': key } }),
  });
}

export async function read(p: TestPlayer, path: string): Promise<Response> {
  return await get(path, { cookie: p.cookie, ip: p.ip });
}

export interface SeedInfoBody {
  index: number;
  commitment: string;
  clientSeed: string;
  nextNonce: number;
  hasOpenBet: boolean;
}

/** Graine serveur d'une paire, dérivée comme le fait l'API (sert aux tests de non-fuite et aux parties `mines`). */
export function derivedSeed(userId: string, index: number): Promise<string> {
  return deriveServerSeed((env as unknown as Env).GAME_SEED_KEY ?? '', userId, index);
}

/** Disposition des pièges d'une partie, recalculée par le test à partir des seules données publiques + la clé maître. */
export async function layoutOfBet(
  userId: string,
  seed: { index: number; clientSeed: string; nonce: number },
  config: Pick<MinesConfig, 'cells'>,
  mines: number,
): Promise<number[]> {
  const draw = await drawerFor(
    await derivedSeed(userId, seed.index),
    'mines',
    seed.clientSeed,
    seed.nonce,
  );
  return minesLayout(config.cells, mines, draw);
}
