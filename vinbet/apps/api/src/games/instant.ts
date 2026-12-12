import {
  drawerFor,
  effectiveMaxBet,
  instantPayout,
  isInstantEngine,
  maxM100Of,
  minesLayout,
  minesM100,
  minesState,
  minesTable,
  parseInstantConfig,
  parseMinesConfig,
  resolveCoinflip,
  resolveDice,
  resolveWheel,
  wheelTable,
  type CoinflipConfig,
  type DiceConfig,
  type InstantConfig,
  type InstantEngineType,
  type MinesConfig,
  type Side,
  type WheelConfig,
} from '@vinbet/shared/games/crash';
import type { Bet, OpenBet, Rules } from '@vinbet/shared/schemas';
import type { Env } from '../env.ts';
import type { Queryable, Sql, Tx } from '../lib/db.ts';
import { AppError } from '../lib/errors.ts';
import type { Logger } from '../lib/logger.ts';
import { getSystemAccounts, getUserAccounts } from '../modules/wallet/accounts.ts';
import { LedgerError } from '../modules/wallet/errors.ts';
import { betStakeEntry } from '../modules/wallet/operations.ts';
import { postEntry } from '../modules/wallet/post-entry.ts';
import { lockActiveSeed, serverSeedOf } from './seeds.ts';
import { settleBetIn, type SettleDecision } from './settle.ts';

/**
 * Jeux instantanés (L7, doc 09 § 14) : Pile ou Face, Dés Duel, La Roue (règlement immédiat) et Chasse au trésor
 * (partie en plusieurs requêtes). Un pari = UNE transaction : session déjà validée par la route, jeu `live`,
 * configuration relue dans la transaction, verrou de la paire de graines, mise (`postEntry`), ligne `bets`,
 * tirage et règlement (`settleBetIn`). Aucun appel réseau dedans. Le joueur n'est informé qu'après le COMMIT.
 */

/** Seuil de l'alerte `bet.large_win`. */
export const LARGE_WIN_XOF = 1_000_000;

export interface InstantGame {
  readonly id: string;
  readonly slug: string;
  readonly status: string;
  readonly engine: InstantEngineType;
  readonly rawConfig: unknown;
}

interface GameRow {
  id: string;
  slug: string;
  status: string;
  engine_type: string;
  config: unknown;
}

/** Jeu instantané par slug ; inconnu, masqué ou d'un autre moteur : même `404 not_found`. */
export async function loadInstantGame(q: Queryable, slug: string): Promise<InstantGame> {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) throw new AppError('not_found');
  const rows = await q<GameRow[]>`
    SELECT id, slug, status, engine_type, config FROM games WHERE slug = ${slug}`;
  const row = rows[0];
  if (!row || row.status === 'hidden' || !isInstantEngine(row.engine_type)) {
    throw new AppError('not_found');
  }
  return {
    id: row.id,
    slug: row.slug,
    status: row.status,
    engine: row.engine_type,
    rawConfig: row.config,
  };
}

/** Configuration validée (RTP exact recalculé) ou `409 game_unavailable`. */
function configOf(game: InstantGame, log?: Logger): InstantConfig {
  const config = parseInstantConfig(game.engine, game.rawConfig);
  if (config === null) {
    log?.error('game.config_invalid', { game: game.slug });
    throw new AppError('game_unavailable');
  }
  return config;
}

// --- Bornes de mise -----------------------------------------------------------------------------------

function minPositiveM100(engine: InstantEngineType, config: InstantConfig, mines: number): number {
  switch (engine) {
    case 'coinflip':
      return (config as CoinflipConfig).winM100;
    case 'dice': {
      const c = config as DiceConfig;
      return c.tieM100 > 0 ? Math.min(c.winM100, c.tieM100) : c.winM100;
    }
    case 'wheel':
      return Math.min(...(config as WheelConfig).segments.filter((m) => m > 0));
    case 'mines': {
      const c = config as MinesConfig;
      return minesM100(c.cells, mines, 1, c.rtpBp);
    }
  }
}

/**
 * Bornes EFFECTIVES de la mise : `max = min(maxBet, ⌊maxPayout × 100 / m100max⌋)` (aucun paiement n'est tronqué) ;
 * `min` relevé si un gain positif arrondirait à 0 (un pari `WON` paie toujours ≥ 1 XOF).
 */
export function betBounds(
  engine: InstantEngineType,
  config: InstantConfig,
  mines: number,
): { min: number; max: number } {
  const max = effectiveMaxBet(config, maxM100Of(engine, config, mines));
  const smallest = Math.ceil(100 / minPositiveM100(engine, config, mines));
  return { min: Math.max(config.minBet, smallest), max };
}

// --- Règles publiques ---------------------------------------------------------------------------------

/** `GET /api/games/:slug/rules` : limites effectives et règles, calculées par le serveur. */
export function rulesOf(game: InstantGame, log?: Logger): Rules {
  const config = configOf(game, log);
  const mines = game.engine === 'mines' ? (config as MinesConfig).defaultMines : 0;
  const bounds = betBounds(game.engine, config, mines);
  const base = {
    engineType: game.engine,
    status: game.status as Rules['status'],
    limits: { minBet: bounds.min, maxBet: bounds.max, maxPayout: config.maxPayout },
    rtpBp: config.rtpBp,
  };
  switch (game.engine) {
    case 'coinflip':
      return { ...base, rules: { winM100: (config as CoinflipConfig).winM100 } };
    case 'dice': {
      const c = config as DiceConfig;
      return { ...base, rules: { winM100: c.winM100, tieM100: c.tieM100, dice: 2, faces: 6 } };
    }
    case 'wheel': {
      const c = config as WheelConfig;
      return { ...base, rules: { segments: c.segments, table: wheelTable(c.segments) } };
    }
    case 'mines': {
      const c = config as MinesConfig;
      const table: Record<string, number[]> = {};
      const maxBet: Record<string, number> = {};
      for (const m of c.mineChoices) {
        table[String(m)] = minesTable(c, m);
        maxBet[String(m)] = betBounds('mines', c, m).max;
      }
      return {
        ...base,
        rules: {
          cells: c.cells,
          columns: c.columns,
          mineChoices: c.mineChoices,
          defaultMines: c.defaultMines,
          openTtlMs: c.openTtlMs,
          table,
          maxBet,
        },
      };
    }
  }
}

// --- Lecture d'un pari --------------------------------------------------------------------------------

interface BetRow {
  id: string;
  slug: string;
  status: 'PLACED' | 'WON' | 'LOST' | 'REFUNDED';
  stake: number;
  payout: number | null;
  cashed_m100: number | null;
  params: Record<string, unknown>;
  result: Record<string, unknown> | null;
  config: unknown;
  created_at: Date;
  seed_nonce: number;
  client_seed: string;
  seed_index: number;
  commitment: string;
  seed_status: string;
  revealed_seed: string | null;
  user_id: string;
}

/** Colonnes d'un pari avec sa paire de graines (fragment SQL, jamais de texte libre). */
const betColumns = (q: Queryable) => q`
  b.id, g.slug, b.status, b.stake, b.payout, b.cashed_m100, b.params, b.result, b.config, b.created_at,
  b.seed_nonce, b.client_seed, gs.seed_index, gs.commitment, gs.status AS seed_status,
  gs.revealed_seed, b.user_id`;

function seedOf(r: BetRow): Bet['seed'] {
  return {
    index: r.seed_index,
    commitment: r.commitment,
    clientSeed: r.client_seed,
    nonce: r.seed_nonce,
    // La graine n'est visible QUE si la paire est révélée (rotation).
    revealedSeed: r.seed_status === 'REVEALED' ? r.revealed_seed : null,
  };
}

function toBet(r: BetRow, withConfig: boolean): Bet {
  if (r.status === 'PLACED') throw new Error('bet_not_final');
  return {
    id: r.id,
    game: r.slug,
    status: r.status,
    stake: r.stake,
    payout: r.status === 'WON' ? r.payout : null,
    m100: r.status === 'WON' ? (r.cashed_m100 ?? 0) : r.status === 'REFUNDED' ? 100 : 0,
    params: r.params,
    result: r.result ?? {},
    seed: seedOf(r),
    ...(withConfig && r.config !== null && typeof r.config === 'object'
      ? { config: r.config as Record<string, unknown> }
      : {}),
    createdAt: r.created_at.toISOString(),
  };
}

function picksOf(r: Pick<BetRow, 'result'>): number[] {
  const picks = r.result?.picks;
  return Array.isArray(picks) ? picks.filter((p): p is number => Number.isInteger(p)) : [];
}

function minesOf(r: Pick<BetRow, 'params'>): number {
  const m = r.params.mines;
  if (typeof m !== 'number' || !Number.isInteger(m)) throw new Error('bet_params_invalid');
  return m;
}

/** Vue d'une partie OUVERTE : jamais la disposition des pièges. */
function toOpenBet(r: BetRow, log?: Logger): OpenBet {
  const config = parseMinesConfig(r.config);
  if (config === null) {
    log?.error('game.config_invalid', { game: r.slug, where: 'open_bet' });
    throw new AppError('game_unavailable');
  }
  const mines = minesOf(r);
  const s = minesState(config, r.stake, mines, picksOf(r));
  return {
    id: r.id,
    game: r.slug,
    status: 'PLACED',
    stake: r.stake,
    params: { mines },
    state: {
      picks: [...s.picks],
      currentM100: s.currentM100,
      currentPayout: s.currentPayout,
      nextM100: s.nextM100,
      canCashOut: s.canCashOut,
    },
    seed: seedOf(r),
    createdAt: r.created_at.toISOString(),
  };
}

export type BetView = Bet | OpenBet;

function toView(r: BetRow, log?: Logger): BetView {
  return r.status === 'PLACED' ? toOpenBet(r, log) : toBet(r, false);
}

async function readBet(q: Queryable, betId: string): Promise<BetRow | undefined> {
  const rows = await q<BetRow[]>`
    SELECT ${betColumns(q)}
      FROM bets b JOIN games g ON g.id = b.game_id JOIN game_seeds gs ON gs.id = b.seed_id
     WHERE b.id = ${betId}`;
  return rows[0];
}

// --- Placement ----------------------------------------------------------------------------------------

export interface PlaceArgs {
  readonly userId: string;
  readonly slug: string;
  readonly clientRef: string;
  readonly stake: number;
  readonly side?: Side;
  readonly mines?: number;
}

export interface PlaceOutcome {
  readonly view: BetView;
  readonly replayed: boolean;
}

/** Paramètres du pari tels que fournis (sans lire la configuration : sert aussi au rejeu). */
function rawParams(engine: InstantEngineType, args: PlaceArgs): Record<string, unknown> {
  switch (engine) {
    case 'coinflip':
      if (args.side !== 'pile' && args.side !== 'face') {
        throw new AppError('validation_failed', { details: { fields: ['side'] } });
      }
      return { side: args.side };
    case 'mines':
      if (args.mines === undefined || !Number.isInteger(args.mines)) {
        throw new AppError('validation_failed', { details: { fields: ['mines'] } });
      }
      return { mines: args.mines };
    default:
      return {};
  }
}

function paramsOf(
  game: InstantGame,
  config: InstantConfig,
  args: PlaceArgs,
): Record<string, unknown> {
  const params = rawParams(game.engine, args);
  if (
    game.engine === 'mines' &&
    !(config as MinesConfig).mineChoices.includes(params.mines as number)
  ) {
    throw new AppError('validation_failed', { details: { fields: ['mines'] } });
  }
  return params;
}

const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

function pgConstraint(err: unknown): string | null {
  const e = err as { code?: unknown; constraint_name?: unknown } | null;
  return typeof e === 'object' &&
    e !== null &&
    e.code === '23505' &&
    typeof e.constraint_name === 'string'
    ? e.constraint_name
    : null;
}

export interface InstantDeps {
  readonly sql: Sql;
  readonly env: Env;
  readonly log: Logger;
}

/** Rejeu d'une même `Idempotency-Key` : même pari si le contenu est identique, sinon `idempotency_conflict`. */
async function replayOf(
  q: Queryable,
  game: InstantGame,
  args: PlaceArgs,
  log: Logger,
): Promise<PlaceOutcome | null> {
  const rows = await q<{ id: string; game_id: string; stake: number; params: unknown }[]>`
    SELECT id, game_id, stake, params FROM bets
     WHERE user_id = ${args.userId} AND client_ref = ${args.clientRef}`;
  const found = rows[0];
  if (!found) return null;
  const mine =
    found.game_id === game.id &&
    found.stake === args.stake &&
    sameJson(found.params, rawParams(game.engine, args));
  if (!mine) throw new AppError('idempotency_conflict');
  const row = await readBet(q, found.id);
  if (!row) throw new Error('bet_vanished');
  return { view: toView(row, log), replayed: true };
}

export async function placeInstantBet(deps: InstantDeps, args: PlaceArgs): Promise<PlaceOutcome> {
  const { sql, env, log } = deps;
  let outcome: PlaceOutcome;
  try {
    outcome = await sql.begin(async (tx) => {
      const game = await loadInstantGame(tx, args.slug);
      // Le verrou de la paire sérialise les placements du joueur (nonce sans trou, rejeu fiable).
      const pair = await lockActiveSeed(tx, env, args.userId, log);

      const replay = await replayOf(tx, game, args, log);
      if (replay) return replay;

      if (game.status !== 'live') throw new AppError('game_unavailable');
      const config = configOf(game, log);
      const params = paramsOf(game, config, args);
      const mines = game.engine === 'mines' ? (params.mines as number) : 0;

      const bounds = betBounds(game.engine, config, mines);
      if (!Number.isSafeInteger(args.stake) || args.stake < bounds.min || args.stake > bounds.max) {
        throw new AppError('bet_out_of_range', { details: { min: bounds.min, max: bounds.max } });
      }
      if (game.engine === 'mines') {
        const open = await tx<{ id: string }[]>`
          SELECT id FROM bets WHERE user_id = ${args.userId} AND game_id = ${game.id}
             AND status = 'PLACED' AND round_id IS NULL`;
        if (open.length > 0) throw new AppError('bet_in_progress');
      }

      // Tirage d'abord (échoue tôt si la clé maître manque), argent ensuite.
      const serverSeed = await serverSeedOf(env, args.userId, pair.index, log);
      const nonce = pair.nextNonce;
      const draw = await drawerFor(serverSeed, game.engine, pair.clientSeed, nonce);
      await tx`UPDATE game_seeds SET next_nonce = next_nonce + 1 WHERE id = ${pair.id}`;

      const betId = crypto.randomUUID();
      const ctx = {
        user: await getUserAccounts(tx, args.userId),
        system: await getSystemAccounts(tx),
      };
      const entry = await postEntry(tx, betStakeEntry(ctx, betId, args.stake));

      let m100 = 0;
      let result: Record<string, unknown> = { picks: [] };
      if (game.engine === 'coinflip') {
        const r = resolveCoinflip(config as CoinflipConfig, { side: params.side as Side }, draw);
        m100 = r.m100;
        result = { ...r.result };
      } else if (game.engine === 'dice') {
        const r = resolveDice(config as DiceConfig, {}, draw);
        m100 = r.m100;
        result = {
          player: [...r.result.player],
          bank: [...r.result.bank],
          outcome: r.result.outcome,
        };
      } else if (game.engine === 'wheel') {
        const r = resolveWheel(config as WheelConfig, {}, draw);
        m100 = r.m100;
        result = { ...r.result };
      }

      await tx`
        INSERT INTO bets (id, user_id, game_id, client_ref, stake, stake_entry_id,
                          seed_id, seed_nonce, client_seed, params, result, config)
        VALUES (${betId}, ${args.userId}, ${game.id}, ${args.clientRef}, ${args.stake}, ${entry.entryId},
                ${pair.id}, ${nonce}, ${pair.clientSeed}, ${tx.json(params)},
                ${tx.json(result)}, ${tx.json(game.rawConfig as never)})`;

      if (game.engine !== 'mines') {
        const payout = instantPayout(args.stake, m100);
        const decision: SettleDecision =
          m100 > 0 ? { kind: 'WON', m100, payout } : { kind: 'LOST' };
        const settled = await settleBetIn(tx, betId, decision);
        if (!settled.applied) throw new Error('settle_not_applied');
      }
      const row = await readBet(tx, betId);
      if (!row) throw new Error('bet_vanished');
      return { view: toView(row, log), replayed: false };
    });
  } catch (err) {
    if (err instanceof LedgerError && err.code === 'insufficient_funds') {
      throw new AppError('insufficient_funds');
    }
    const constraint = pgConstraint(err);
    if (constraint === 'bets_one_open_instant') throw new AppError('bet_in_progress');
    if (constraint === 'bets_client_ref_key') {
      // Placement concurrent de la même clé qui vient de valider : c'est un rejeu.
      const game = await loadInstantGame(sql, args.slug);
      const replay = await replayOf(sql, game, args, log);
      if (replay) return replay;
    }
    throw err;
  }
  if (!outcome.replayed && outcome.view.status === 'WON' && 'payout' in outcome.view) {
    const payout = outcome.view.payout ?? 0;
    if (payout >= LARGE_WIN_XOF) log.warn('bet.large_win', { betId: outcome.view.id, payout });
  }
  return outcome;
}

// --- Chasse au trésor : partie ouverte ----------------------------------------------------------------

/** Partie ouverte du joueur sur ce jeu (`null` si aucune). */
export async function openMinesBet(
  sql: Sql,
  userId: string,
  game: InstantGame,
  log?: Logger,
): Promise<OpenBet | null> {
  const rows = await sql<BetRow[]>`
    SELECT ${betColumns(sql)}
      FROM bets b JOIN games g ON g.id = b.game_id JOIN game_seeds gs ON gs.id = b.seed_id
     WHERE b.user_id = ${userId} AND b.game_id = ${game.id} AND b.status = 'PLACED' AND b.round_id IS NULL`;
  const row = rows[0];
  return row ? toOpenBet(row, log) : null;
}

function requireMines(game: InstantGame): void {
  if (game.engine !== 'mines') throw new AppError('not_found');
}

/** Pari verrouillé (`FOR UPDATE`) ; autre joueur, autre jeu ou id inconnu : même `404 bet_not_found`. */
async function lockMinesBet(
  tx: Tx,
  userId: string,
  game: InstantGame,
  betId: string,
): Promise<BetRow> {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(betId)) {
    throw new AppError('bet_not_found');
  }
  const locked = await tx<{ id: string }[]>`
    SELECT id FROM bets
     WHERE id = ${betId} AND game_id = ${game.id}
       AND user_id = ${userId}
       FOR UPDATE`;
  if (!locked[0]) throw new AppError('bet_not_found');
  const row = await readBet(tx, betId);
  if (!row) throw new AppError('bet_not_found');
  return row;
}

/** Disposition des pièges, recalculée à chaque action (jamais stockée ni renvoyée tant que la partie est ouverte). */
async function layoutOf(
  env: Env,
  row: BetRow,
  config: MinesConfig,
  mines: number,
  log?: Logger,
): Promise<number[]> {
  const serverSeed = await serverSeedOf(env, row.user_id, row.seed_index, log);
  const draw = await drawerFor(serverSeed, 'mines', row.client_seed, row.seed_nonce);
  return minesLayout(config.cells, mines, draw);
}

function minesConfigOf(row: BetRow, log?: Logger): MinesConfig {
  const config = parseMinesConfig(row.config);
  if (config === null) {
    log?.error('game.config_invalid', { game: row.slug, where: 'open_bet' });
    throw new AppError('game_unavailable');
  }
  return config;
}

async function finishWon(
  tx: Tx,
  row: BetRow,
  picks: number[],
  layout: number[],
  m100: number,
  payout: number,
): Promise<void> {
  await tx`
    UPDATE bets SET result = ${tx.json({ picks, hit: null, mines: layout })}
     WHERE id = ${row.id} AND status = 'PLACED'`;
  const out = await settleBetIn(tx, row.id, { kind: 'WON', m100, payout });
  if (!out.applied) throw new AppError('bet_closed');
}

async function touch(tx: Tx, betId: string, picks: number[]): Promise<void> {
  // `GREATEST` : `now()` est l'heure de DÉBUT de la transaction ; un `touched_at` ne recule jamais (trigger).
  await tx`
    UPDATE bets SET result = ${tx.json({ picks })}, touched_at = GREATEST(touched_at, now())
     WHERE id = ${betId} AND status = 'PLACED'`;
}

/** `POST …/bets/:id/reveal` : révèle une case. Case déjà révélée : état courant, sans effet. */
export async function revealCell(
  deps: InstantDeps,
  userId: string,
  slug: string,
  betId: string,
  cell: number,
): Promise<BetView> {
  const { sql, env, log } = deps;
  const view = await sql.begin(async (tx) => {
    const game = await loadInstantGame(tx, slug);
    requireMines(game);
    const row = await lockMinesBet(tx, userId, game, betId);
    if (row.status !== 'PLACED') throw new AppError('bet_closed');
    const config = minesConfigOf(row, log);
    if (!Number.isInteger(cell) || cell < 0 || cell >= config.cells) {
      throw new AppError('validation_failed', { details: { fields: ['cell'] } });
    }
    if (game.status !== 'live') throw new AppError('game_unavailable');

    const mines = minesOf(row);
    const picks = picksOf(row);
    if (picks.includes(cell)) return toOpenBet(row, log);

    const layout = await layoutOf(env, row, config, mines, log);
    if (layout.includes(cell)) {
      await tx`
        UPDATE bets SET result = ${tx.json({ picks, hit: cell, mines: layout })}
         WHERE id = ${row.id} AND status = 'PLACED'`;
      const out = await settleBetIn(tx, row.id, { kind: 'LOST' });
      if (!out.applied) throw new AppError('bet_closed');
    } else {
      const next = [...picks, cell];
      const state = minesState(config, row.stake, mines, next);
      if (state.mustCashOut) {
        await finishWon(tx, row, next, layout, state.currentM100, state.currentPayout);
      } else {
        await touch(tx, row.id, next);
      }
    }
    const fresh = await readBet(tx, row.id);
    if (!fresh) throw new Error('bet_vanished');
    return toView(fresh, log);
  });
  logLargeWin(log, view);
  return view;
}

/** `POST …/bets/:id/cashout` : encaisse au palier atteint. Déjà encaissée : même résultat. */
export async function cashOut(
  deps: InstantDeps,
  userId: string,
  slug: string,
  betId: string,
): Promise<BetView> {
  const { sql, env, log } = deps;
  const { view, fresh } = await sql.begin(async (tx) => {
    const game = await loadInstantGame(tx, slug);
    requireMines(game);
    const row = await lockMinesBet(tx, userId, game, betId);
    // Un pari déjà encaissé renvoie le même résultat (rejeu) ; perdu ou remboursé : terminé autrement.
    if (row.status === 'WON') return { view: toBet(row, false), fresh: false };
    if (row.status !== 'PLACED') throw new AppError('bet_closed');
    const config = minesConfigOf(row, log);
    const mines = minesOf(row);
    const picks = picksOf(row);
    if (picks.length === 0) throw new AppError('cashout_unavailable');
    // L'encaissement reste possible même si le jeu passe en maintenance (on ne retient jamais l'argent).
    const state = minesState(config, row.stake, mines, picks);
    const layout = await layoutOf(env, row, config, mines, log);
    await finishWon(tx, row, picks, layout, state.currentM100, state.currentPayout);
    const done = await readBet(tx, row.id);
    if (!done) throw new Error('bet_vanished');
    return { view: toBet(done, false), fresh: true };
  });
  if (fresh) logLargeWin(log, view);
  return view;
}

function logLargeWin(log: Logger, view: BetView): void {
  if (view.status === 'WON' && 'payout' in view && (view.payout ?? 0) >= LARGE_WIN_XOF) {
    log.warn('bet.large_win', { betId: view.id, payout: view.payout });
  }
}

// --- Parties abandonnées (cron) -----------------------------------------------------------------------

const EXPIRE_BATCH = 100;

/**
 * Parties `mines` sans action depuis `openTtlMs` (instantané de la config du pari) : encaissées au palier atteint
 * (≥ 1 case), sinon remboursées. Même garde `PLACED` que les actions du joueur : aucun double règlement.
 */
export async function settleStaleOpenBets(
  sql: Sql,
  env: Env,
  log: Logger,
): Promise<{ expired: number }> {
  const stale = await sql<{ id: string }[]>`
    SELECT id FROM bets
     WHERE status = 'PLACED' AND round_id IS NULL
       AND touched_at < now() - ((config->>'openTtlMs')::bigint * interval '1 millisecond')
     ORDER BY touched_at LIMIT ${EXPIRE_BATCH}`;
  let expired = 0;
  for (const { id } of stale) {
    try {
      const done = await sql.begin(async (tx) => {
        const locked = await tx<{ id: string }[]>`
          SELECT id FROM bets
           WHERE id = ${id} AND status = 'PLACED'
             AND touched_at < now() - ((config->>'openTtlMs')::bigint * interval '1 millisecond')
             FOR UPDATE SKIP LOCKED`;
        if (!locked[0]) return null;
        const row = await readBet(tx, id);
        if (row?.status !== 'PLACED') return null;
        const config = minesConfigOf(row, log);
        const mines = minesOf(row);
        const picks = picksOf(row);
        const layout = await layoutOf(env, row, config, mines, log);
        const result = { picks, hit: null, mines: layout };
        if (picks.length > 0) {
          const state = minesState(config, row.stake, mines, picks);
          await tx`UPDATE bets SET result = ${tx.json(result)} WHERE id = ${id} AND status = 'PLACED'`;
          const out = await settleBetIn(tx, id, {
            kind: 'WON',
            m100: state.currentM100,
            payout: state.currentPayout,
          });
          return out.applied ? { status: 'WON', payout: state.currentPayout } : null;
        }
        await tx`UPDATE bets SET result = ${tx.json(result)} WHERE id = ${id} AND status = 'PLACED'`;
        const out = await settleBetIn(tx, id, { kind: 'REFUNDED' });
        return out.applied ? { status: 'REFUNDED', payout: 0 } : null;
      });
      if (done) {
        expired += 1;
        log.info('bet.expired', { betId: id, status: done.status });
        if (done.payout >= LARGE_WIN_XOF)
          log.warn('bet.large_win', { betId: id, payout: done.payout });
      }
    } catch (err) {
      log.error('bet.settle_failed', { betId: id, err });
    }
  }
  return { expired };
}

// --- Historique ---------------------------------------------------------------------------------------

function encodeCursor(at: Date, id: string): string {
  return btoa(`${at.toISOString()}|${id}`)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function decodeCursor(cursor: string): { at: string; id: string } {
  try {
    const padded = cursor.replace(/-/g, '+').replace(/_/g, '/');
    const [at, id] = atob(padded).split('|');
    if (
      at === undefined ||
      id === undefined ||
      Number.isNaN(Date.parse(at)) ||
      !/^[0-9a-f-]{36}$/.test(id)
    ) {
      throw new Error('bad');
    }
    return { at, id };
  } catch {
    throw new AppError('validation_failed', { details: { fields: ['cursor'] } });
  }
}

/** Derniers paris TERMINÉS du joueur sur ce jeu, du plus récent au plus ancien. */
export async function listBets(
  sql: Sql,
  userId: string,
  game: InstantGame,
  limit: number,
  cursor: string | undefined,
): Promise<{ items: Bet[]; nextCursor: string | null }> {
  const after = cursor === undefined ? null : decodeCursor(cursor);
  const rows = await sql<BetRow[]>`
    SELECT ${betColumns(sql)}
      FROM bets b JOIN games g ON g.id = b.game_id JOIN game_seeds gs ON gs.id = b.seed_id
     WHERE b.user_id = ${userId} AND b.game_id = ${game.id} AND b.status <> 'PLACED'
       AND b.round_id IS NULL
       AND (${after === null}::boolean OR (b.created_at, b.id) < (${after?.at ?? null}::timestamptz, ${after?.id ?? null}::uuid))
     ORDER BY b.created_at DESC, b.id DESC
     LIMIT ${limit + 1}`;
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    items: page.map((r) => toBet(r, true)),
    nextCursor: rows.length > limit && last ? encodeCursor(last.created_at, last.id) : null,
  };
}
