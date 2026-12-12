import { Hono, type Context } from 'hono';
import { isValidSlug, type PublicGameStatus } from '@vinbet/shared/games';
import type { Game } from '@vinbet/shared/schemas';
import type { HonoEnv } from '../../env.ts';
import { bytesToBase64Url, sha256 } from '../../lib/crypto.ts';
import { withDb } from '../../lib/db-middleware.ts';
import { AppError } from '../../lib/errors.ts';
import { readLimit } from '../../lib/rate-limit.ts';

/**
 * Catalogue public (doc 05 § 3 bis). Seule dérogation à `no-store` (DF-32) : aucune donnée
 * personnelle, aucun cookie lu ni posé. Cache court (30 s) + ETag : un changement en base est
 * visible partout en 30 s au plus, sans purge.
 */
export const catalogRoutes = new Hono<HonoEnv>();

const CACHE_CONTROL = 'public, max-age=30';

interface GameRow {
  id: string;
  slug: string;
  name: string;
  tagline: string;
  engine_type: string;
  status: PublicGameStatus;
  thumbnail_path: string | null;
}

function toGame(row: GameRow): Game {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    tagline: row.tagline,
    engineType: row.engine_type,
    status: row.status,
    thumbnailPath: row.thumbnail_path,
  };
}

/** `ETag` fort : SHA-256 du corps tronqué à 128 bits, base64url, entre guillemets. */
async function etagOf(body: string): Promise<string> {
  const digest = await sha256(body);
  return `"${bytesToBase64Url(digest.slice(0, 16))}"`;
}

function matches(ifNoneMatch: string | undefined, etag: string): boolean {
  if (ifNoneMatch === undefined) return false;
  if (ifNoneMatch.trim() === '*') return true;
  return ifNoneMatch.split(',').some((t) => t.trim().replace(/^W\//, '') === etag);
}

/** Réponse JSON avec `ETag` et cache court ; `304` si le client est à jour. */
async function cachedJson(c: Context<HonoEnv>, payload: unknown): Promise<Response> {
  const body = JSON.stringify(payload);
  const etag = await etagOf(body);
  const headers = { ETag: etag, 'Cache-Control': CACHE_CONTROL };
  if (matches(c.req.header('If-None-Match'), etag)) return c.body(null, 304, headers);
  return c.body(body, 200, { ...headers, 'Content-Type': 'application/json; charset=UTF-8' });
}

catalogRoutes.get('/', readLimit, withDb, async (c) => {
  const rows = await c.get('sql')<GameRow[]>`
    SELECT id, slug, name, tagline, engine_type, status, thumbnail_path
      FROM games
     WHERE status <> 'hidden'
     ORDER BY sort_order, name`;
  return cachedJson(c, { items: rows.map(toGame), nextCursor: null });
});

catalogRoutes.get('/:slug', readLimit, withDb, async (c) => {
  const slug = c.req.param('slug');
  // Slug mal formé, inconnu ou `hidden` : même réponse (aucune fuite sur l'existence d'un jeu masqué).
  if (!isValidSlug(slug)) throw new AppError('not_found');
  const rows = await c.get('sql')<GameRow[]>`
    SELECT id, slug, name, tagline, engine_type, status, thumbnail_path
      FROM games
     WHERE slug = ${slug} AND status <> 'hidden'`;
  const row = rows[0];
  if (!row) throw new AppError('not_found');
  return cachedJson(c, toGame(row));
});
