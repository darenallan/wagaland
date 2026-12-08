import { parseCrashConfig, type CrashConfig } from '@vinbet/shared/games/crash';
import type { Queryable } from '../lib/db.ts';

/**
 * Accès aux jeux, manches et paris d'Envol (doc 09 §§ 5 et 8, doc 10/envol § 7).
 * SQL paramétré uniquement. Les écritures de manche suivent la machine d'états gardée par le trigger
 * `game_rounds_guard` : BETTING → RUNNING → ENDED, ou → CANCELLED.
 */

export interface GameRecord {
  readonly id: string;
  readonly slug: string;
  readonly status: 'live' | 'coming_soon' | 'maintenance' | 'hidden';
  readonly engineType: string;
  readonly config: CrashConfig | null;
}

interface GameRow {
  id: string;
  slug: string;
  status: GameRecord['status'];
  engine_type: string;
  config: unknown;
}

function toGame(row: GameRow): GameRecord {
  return {
    id: row.id,
    slug: row.slug,
    status: row.status,
    engineType: row.engine_type,
    config: row.engine_type === 'crash' ? parseCrashConfig(row.config) : null,
  };
}

export async function getGameBySlug(sql: Queryable, slug: string): Promise<GameRecord | null> {
  const rows = await sql<GameRow[]>`
    SELECT id, slug, status, engine_type, config FROM games WHERE slug = ${slug}`;
  return rows[0] ? toGame(rows[0]) : null;
}

export async function getGameById(sql: Queryable, id: string): Promise<GameRecord | null> {
  const rows = await sql<GameRow[]>`
    SELECT id, slug, status, engine_type, config FROM games WHERE id = ${id}`;
  return rows[0] ? toGame(rows[0]) : null;
}

export type RoundStatus = 'BETTING' | 'RUNNING' | 'ENDED' | 'CANCELLED';

export interface RoundRecord {
  readonly id: string;
  readonly gameId: string;
  readonly nonce: number;
  readonly status: RoundStatus;
  readonly commitment: string;
  readonly config: CrashConfig;
  readonly serverSeed: string | null;
  readonly resultM100: number | null;
  readonly bettingEndsAt: Date;
  readonly startedAt: Date | null;
  readonly endedAt: Date | null;
}

interface RoundRow {
  id: string;
  game_id: string;
  nonce: number;
  status: RoundStatus;
  commitment: string;
  config: unknown;
  server_seed: string | null;
  result_m100: number | null;
  betting_ends_at: Date;
  started_at: Date | null;
  ended_at: Date | null;
}

function toRound(row: RoundRow): RoundRecord {
  const config = parseCrashConfig(row.config);
  if (config === null) throw new Error('round_config_invalid');
  return {
    id: row.id,
    gameId: row.game_id,
    nonce: row.nonce,
    status: row.status,
    commitment: row.commitment,
    config,
    serverSeed: row.server_seed,
    resultM100: row.result_m100,
    bettingEndsAt: row.betting_ends_at,
    startedAt: row.started_at,
    endedAt: row.ended_at,
  };
}

/**
 * Ouvre une manche `BETTING` (numéro = dernier + 1). `betting_ends_at` vient de l'horloge de la base :
 * c'est elle qui arbitre les placements. La graine n'est PAS écrite (jamais avant `ENDED`).
 */
export async function openRound(
  sql: Queryable,
  args: { gameId: string; commitment: string; config: CrashConfig },
): Promise<RoundRecord> {
  const rows = await sql<RoundRow[]>`
    INSERT INTO game_rounds (game_id, nonce, commitment, config, betting_ends_at)
    SELECT ${args.gameId}, COALESCE(max(nonce), 0) + 1, ${args.commitment}, ${sql.json(args.config)},
           now() + make_interval(secs => ${args.config.bettingMs / 1000})
      FROM game_rounds WHERE game_id = ${args.gameId}
    RETURNING id, game_id, nonce, status, commitment, config, server_seed, result_m100,
              betting_ends_at, started_at, ended_at`;
  const row = rows[0];
  if (!row) throw new Error('round_not_created');
  return toRound(row);
}

/**
 * `BETTING` → `RUNNING`. Le `UPDATE` attend les placements en cours (qui lisent la manche `FOR SHARE`) :
 * un pari est soit validé avant, soit refusé (`round_closed`) — jamais d'état intermédiaire.
 * Renvoie l'heure de départ de la base, ou `null` si la manche n'était plus `BETTING`.
 */
export async function startRound(sql: Queryable, roundId: string): Promise<Date | null> {
  const rows = await sql<{ started_at: Date }[]>`
    UPDATE game_rounds SET status = 'RUNNING', started_at = now()
     WHERE id = ${roundId} AND status = 'BETTING'
    RETURNING started_at`;
  return rows[0]?.started_at ?? null;
}

/** `RUNNING` → `ENDED` : la graine et le résultat deviennent publics à cet instant. */
export async function endRound(
  sql: Queryable,
  args: { roundId: string; serverSeed: string; resultM100: number },
): Promise<Date | null> {
  const rows = await sql<{ ended_at: Date }[]>`
    UPDATE game_rounds
       SET status = 'ENDED', server_seed = ${args.serverSeed}, result_m100 = ${args.resultM100},
           ended_at = now()
     WHERE id = ${args.roundId} AND status = 'RUNNING'
    RETURNING ended_at`;
  return rows[0]?.ended_at ?? null;
}

/** Annule une manche non terminée (jamais de graine ni de résultat). */
export async function cancelRound(sql: Queryable, roundId: string): Promise<boolean> {
  const rows = await sql<{ id: string }[]>`
    UPDATE game_rounds SET status = 'CANCELLED'
     WHERE id = ${roundId} AND status IN ('BETTING', 'RUNNING')
    RETURNING id`;
  return rows.length === 1;
}

export async function getRound(sql: Queryable, roundId: string): Promise<RoundRecord | null> {
  const rows = await sql<RoundRow[]>`
    SELECT id, game_id, nonce, status, commitment, config, server_seed, result_m100,
           betting_ends_at, started_at, ended_at
      FROM game_rounds WHERE id = ${roundId}`;
  return rows[0] ? toRound(rows[0]) : null;
}

export interface HistoryEntry {
  readonly id: string;
  readonly nonce: number;
  readonly resultM100: number;
}

/** Dernières manches terminées (publiques : numéro et résultat, jamais de donnée de joueur). */
export async function recentEndedRounds(
  sql: Queryable,
  gameId: string,
  limit: number,
): Promise<HistoryEntry[]> {
  const rows = await sql<{ id: string; nonce: number; result_m100: number }[]>`
    SELECT id, nonce, result_m100 FROM game_rounds
     WHERE game_id = ${gameId} AND status = 'ENDED'
     ORDER BY nonce DESC LIMIT ${limit}`;
  return rows.map((r) => ({ id: r.id, nonce: r.nonce, resultM100: r.result_m100 }));
}
