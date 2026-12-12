import { Hono, type Context } from 'hono';
import * as v from 'valibot';
import {
  ClientKey,
  ClientSeedBody,
  CoinflipBetBody,
  EmptyBody,
  MinesOpenBody,
  MinesRevealBody,
  PlainBetBody,
  RotateSeedBody,
} from '@vinbet/shared/schemas';
import type { HonoEnv } from '../env.ts';
import { withDb } from '../lib/db-middleware.ts';
import { AppError } from '../lib/errors.ts';
import { betLimit, readLimit } from '../lib/rate-limit.ts';
import { parseBody } from '../lib/validate.ts';
import { requireActive, requireSession } from '../modules/auth/session.ts';
import {
  cashOut,
  listBets,
  loadInstantGame,
  openMinesBet,
  placeInstantBet,
  revealCell,
  rulesOf,
  type InstantDeps,
} from './instant.ts';
import { currentSeed, rotateSeed, setClientSeed } from './seeds.ts';

/**
 * Jeux instantanés (doc 05 § 3 septies). Chaque route porte ses propres garde-fous (aucun `use('*')` : ce routeur
 * est monté sous `/api/games`, à côté du catalogue public). L'utilisateur est TOUJOURS celui de la session ;
 * aucun corps n'accepte un joueur, un résultat, un multiplicateur ni un paiement.
 */

const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 50;
const MAX_CURSOR_LENGTH = 200;

function deps(c: Context<HonoEnv>): InstantDeps {
  return { sql: c.get('sql'), env: c.env, log: c.get('logger') };
}

function idempotencyKey(c: Context<HonoEnv>): string {
  const key = v.safeParse(ClientKey, c.req.header('Idempotency-Key'));
  if (!key.success) {
    throw new AppError('validation_failed', { details: { fields: ['Idempotency-Key'] } });
  }
  return key.output;
}

export const instantRoutes = new Hono<HonoEnv>();

/** Règles publiques et limites effectives (aucune donnée personnelle). */
instantRoutes.get('/:slug/rules', readLimit, withDb, async (c) => {
  const game = await loadInstantGame(c.get('sql'), c.req.param('slug'));
  return c.json(rulesOf(game, c.get('logger')));
});

/** Placement : règlement immédiat (Pile ou Face, Dés Duel, La Roue) ou ouverture d'une partie (Chasse au trésor). */
instantRoutes.post('/:slug/bets', betLimit, withDb, requireSession, requireActive, async (c) => {
  const key = idempotencyKey(c);
  const slug = c.req.param('slug');
  const game = await loadInstantGame(c.get('sql'), slug);
  const userId = c.get('auth').user.id;
  let args;
  switch (game.engine) {
    case 'coinflip': {
      const body = await parseBody(c, CoinflipBetBody);
      args = { userId, slug, clientRef: key, stake: body.stake, side: body.side };
      break;
    }
    case 'mines': {
      const body = await parseBody(c, MinesOpenBody);
      args = { userId, slug, clientRef: key, stake: body.stake, mines: body.mines };
      break;
    }
    default: {
      const body = await parseBody(c, PlainBetBody);
      args = { userId, slug, clientRef: key, stake: body.stake };
    }
  }
  const out = await placeInstantBet(deps(c), args);
  return c.json(out.view, out.replayed ? 200 : 201);
});

/** Partie ouverte du joueur (Chasse au trésor) : jamais la disposition des pièges. */
instantRoutes.get(
  '/:slug/bets/open',
  readLimit,
  withDb,
  requireSession,
  requireActive,
  async (c) => {
    const game = await loadInstantGame(c.get('sql'), c.req.param('slug'));
    if (game.engine !== 'mines') throw new AppError('not_found');
    const bet = await openMinesBet(c.get('sql'), c.get('auth').user.id, game, c.get('logger'));
    return c.json({ bet });
  },
);

instantRoutes.post(
  '/:slug/bets/:id/reveal',
  betLimit,
  withDb,
  requireSession,
  requireActive,
  async (c) => {
    const body = await parseBody(c, MinesRevealBody);
    const view = await revealCell(
      deps(c),
      c.get('auth').user.id,
      c.req.param('slug'),
      c.req.param('id'),
      body.cell,
    );
    return c.json(view);
  },
);

instantRoutes.post(
  '/:slug/bets/:id/cashout',
  betLimit,
  withDb,
  requireSession,
  requireActive,
  async (c) => {
    await parseBody(c, EmptyBody);
    const view = await cashOut(
      deps(c),
      c.get('auth').user.id,
      c.req.param('slug'),
      c.req.param('id'),
    );
    return c.json(view);
  },
);

/** Mes derniers paris terminés sur ce jeu (avec de quoi les vérifier une fois la graine révélée). */
instantRoutes.get('/:slug/bets', readLimit, withDb, requireSession, requireActive, async (c) => {
  const game = await loadInstantGame(c.get('sql'), c.req.param('slug'));
  const rawLimit = c.req.query('limit');
  const limit = rawLimit === undefined ? DEFAULT_LIMIT : Number(rawLimit);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    throw new AppError('validation_failed', { details: { fields: ['limit'] } });
  }
  const cursor = c.req.query('cursor');
  if (cursor !== undefined && (cursor === '' || cursor.length > MAX_CURSOR_LENGTH)) {
    throw new AppError('validation_failed', { details: { fields: ['cursor'] } });
  }
  return c.json(await listBets(c.get('sql'), c.get('auth').user.id, game, limit, cursor));
});

/** Paire de graines du joueur (`/api/seeds*`). */
export const seedRoutes = new Hono<HonoEnv>();

seedRoutes.get('/current', readLimit, withDb, requireSession, requireActive, async (c) => {
  return c.json(await currentSeed(c.get('sql'), c.env, c.get('auth').user.id, c.get('logger')));
});

seedRoutes.put('/client-seed', betLimit, withDb, requireSession, requireActive, async (c) => {
  const body = await parseBody(c, ClientSeedBody);
  return c.json(
    await setClientSeed(
      c.get('sql'),
      c.env,
      c.get('auth').user.id,
      body.clientSeed,
      c.get('logger'),
    ),
  );
});

seedRoutes.post('/rotate', betLimit, withDb, requireSession, requireActive, async (c) => {
  const header = c.req.header('Idempotency-Key');
  const key = header === undefined ? crypto.randomUUID() : idempotencyKey(c);
  const body = await parseBody(c, RotateSeedBody);
  return c.json(
    await rotateSeed(
      c.get('sql'),
      c.env,
      c.get('auth').user.id,
      key,
      body.clientSeed,
      c.get('logger'),
    ),
  );
});
