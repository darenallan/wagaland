import { Hono } from 'hono';
import { isValidSlug } from '@vinbet/shared/games';
import type { Round } from '@vinbet/shared/schemas';
import type { HonoEnv } from '../env.ts';
import { withDb } from '../lib/db-middleware.ts';
import { AppError } from '../lib/errors.ts';
import { gameLimit, readLimit } from '../lib/rate-limit.ts';
import { loadSession, readToken } from '../modules/auth/session.ts';
import { HEADER_SESSION, HEADER_SLUG, HEADER_USER } from './crash-room.ts';
import { getGameBySlug, type GameRecord } from './rounds.ts';

/**
 * Routes des jeux en temps réel (doc 05 § 3 sexies) : ouverture de la WebSocket et lecture publique des manches
 * terminées. Aucune route n'accepte d'identifiant de joueur, de résultat ni d'horodatage venant du client.
 */
export const gameRoutes = new Hono<HonoEnv>();

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 20;
const ROOM_NAME = 'main';

function normalizeOrigin(value: string): string {
  return value.trim().replace(/\/+$/, '');
}

async function crashGame(c: { get(k: 'sql'): HonoEnv['Variables']['sql'] }, slug: string) {
  if (!isValidSlug(slug)) throw new AppError('not_found');
  const game = await getGameBySlug(c.get('sql'), slug);
  // Jeu inconnu, masqué ou d'un autre moteur : même réponse (aucune fuite sur l'existence).
  if (!game || game.status === 'hidden' || game.engineType !== 'crash') {
    throw new AppError('not_found');
  }
  return game;
}

gameRoutes.get('/:slug/ws', gameLimit, withDb, async (c) => {
  if (c.req.header('Upgrade')?.toLowerCase() !== 'websocket') {
    throw new AppError('validation_failed');
  }
  // Détournement de WebSocket : l'`Origin` du navigateur doit être celle du site.
  const origin = c.req.header('Origin');
  if (origin === undefined || normalizeOrigin(origin) !== normalizeOrigin(c.env.APP_ORIGIN)) {
    throw new AppError('origin_forbidden');
  }
  const token = readToken(c);
  const session = token === null ? null : await loadSession(c.get('sql'), token);
  if (!session) throw new AppError('unauthenticated');
  if (session.user.status !== 'ACTIVE') throw new AppError('profile_incomplete');

  const game: GameRecord = await crashGame(c, c.req.param('slug'));
  if (game.status !== 'live') throw new AppError('game_unavailable');

  const rooms = c.env.CRASH_ROOM;
  if (!rooms) throw new Error('CRASH_ROOM binding missing');
  const stub = rooms.get(rooms.idFromName(`${game.slug}:${ROOM_NAME}`));
  // En-têtes INTERNES, construits ici : ceux du client ne sont jamais transmis.
  const headers = new Headers({
    Upgrade: 'websocket',
    [HEADER_USER]: session.user.id,
    [HEADER_SESSION]: session.sessionId,
    [HEADER_SLUG]: game.slug,
  });
  const res = await stub.fetch('https://crash-room/ws', { headers });
  if (res.status !== 101 || !res.webSocket) throw new AppError('game_unavailable');
  // Réponse neuve : les en-têtes de celle du Durable Object ne sont pas modifiables.
  return new Response(null, { status: 101, webSocket: res.webSocket });
});

interface RoundRow {
  id: string;
  nonce: number;
  commitment: string;
  server_seed: string;
  result_m100: number;
  config: { rtpBp: number; capM100: number };
  ended_at: Date;
}

function toRound(row: RoundRow): Round {
  return {
    id: row.id,
    nonce: row.nonce,
    commitment: row.commitment,
    serverSeed: row.server_seed,
    resultM100: row.result_m100,
    rtpBp: row.config.rtpBp,
    capM100: row.config.capM100,
    endedAt: row.ended_at.toISOString(),
  };
}

gameRoutes.get('/:slug/rounds', readLimit, withDb, async (c) => {
  const game = await crashGame(c, c.req.param('slug'));
  const raw = c.req.query('limit');
  const parsed = raw === undefined ? DEFAULT_LIMIT : Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_LIMIT) {
    throw new AppError('validation_failed');
  }
  const rows = await c.get('sql')<RoundRow[]>`
    SELECT id, nonce, commitment, server_seed, result_m100, config, ended_at
      FROM game_rounds
     WHERE game_id = ${game.id} AND status = 'ENDED'
     ORDER BY nonce DESC LIMIT ${parsed}`;
  return c.json({ items: rows.map(toRound) });
});

gameRoutes.get('/:slug/rounds/:id', readLimit, withDb, async (c) => {
  const game = await crashGame(c, c.req.param('slug'));
  const id = c.req.param('id');
  const notFound = new AppError('round_not_found');
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id)) throw notFound;
  // Seule une manche TERMINÉE est visible : en cours ou annulée, la réponse est celle d'un id inconnu.
  const rows = await c.get('sql')<RoundRow[]>`
    SELECT id, nonce, commitment, server_seed, result_m100, config, ended_at
      FROM game_rounds
     WHERE id = ${id} AND game_id = ${game.id} AND status = 'ENDED'`;
  const row = rows[0];
  if (!row) throw notFound;
  return c.json(toRound(row));
});
