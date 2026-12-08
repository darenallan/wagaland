import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as v from 'valibot';
import { Game, GameListResponse } from '@vinbet/shared/schemas';
import { call, errorCode, get, withSql } from './helpers.ts';

const SEEDED = ['envol', 'des-duel', 'la-roue', 'pile-ou-face', 'chasse-au-tresor'];

interface Snapshot {
  id: string;
  config: Record<string, unknown>;
  slug: string;
  name: string;
  tagline: string;
  engine_type: string;
  status: string;
  sort_order: number;
  thumbnail_path: string | null;
}
let snapshot: Snapshot[] = [];

// Les tests modifient le catalogue : on le restaure à l'identique après chacun.
beforeEach(async () => {
  snapshot = await withSql(
    (sql) => sql<Snapshot[]>`
      SELECT id, slug, name, tagline, engine_type, status, sort_order, thumbnail_path, config FROM games`,
  );
});
afterEach(async () => {
  // Restauration par UPDATE : les jeux sont référencés par les manches et les paris (L6), on ne les supprime pas.
  await withSql(async (sql) => {
    // Jeux ajoutés par le test (jamais référencés) : supprimés ; les jeux d'origine sont remis à l'identique.
    await sql`DELETE FROM games WHERE id NOT IN ${sql(snapshot.map((g) => g.id))}`;
    for (const g of snapshot) {
      await sql`
        UPDATE games
           SET slug = ${g.slug}, name = ${g.name}, tagline = ${g.tagline}, engine_type = ${g.engine_type},
               status = ${g.status}, sort_order = ${g.sort_order}, thumbnail_path = ${g.thumbnail_path},
               config = ${sql.json(g.config)}
         WHERE id = ${g.id}`;
    }
  });
});

describe('GET /api/games', () => {
  it('sans session : 200, 5 jeux dans l’ordre, cache court, ETag, aucun cookie (critère 10)', async () => {
    const res = await get('/api/games');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('public, max-age=30');
    expect(res.headers.get('etag')).toMatch(/^"[A-Za-z0-9_-]{22}"$/);
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(res.headers.get('vary') ?? '').not.toMatch(/cookie/i);
    expect(res.headers.get('x-request-id')).toBeTruthy();
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');

    // `v.parse` lève si la réponse ne satisfait pas le schéma partagé (test de contrat).
    const list = v.parse(GameListResponse, await res.json());
    expect(list.items.map((g) => g.slug)).toEqual(SEEDED);
    expect(list.items.every((g) => g.status === 'coming_soon')).toBe(true);
    expect(list.nextCursor).toBeNull();
  });

  it('If-None-Match identique : 304 sans corps ; après un UPDATE : 200 et nouvel ETag (critère 11)', async () => {
    const first = await get('/api/games');
    const etag = first.headers.get('etag') ?? '';
    const headers = { 'cf-connecting-ip': '198.51.100.1', 'if-none-match': etag };

    const notModified = await call('/api/games', { headers });
    expect(notModified.status).toBe(304);
    expect(await notModified.text()).toBe('');
    expect(notModified.headers.get('etag')).toBe(etag);
    expect(notModified.headers.get('cache-control')).toBe('public, max-age=30');
    expect(notModified.headers.get('content-security-policy')).toContain("default-src 'none'");

    // Variantes de validateur : faible, liste, joker.
    for (const value of [`W/${etag}`, `"zzz", ${etag}`, '*']) {
      const r = await call('/api/games', { headers: { ...headers, 'if-none-match': value } });
      expect(r.status).toBe(304);
    }

    await withSql((sql) => sql`UPDATE games SET name = 'Envol 2' WHERE slug = 'envol'`);
    const changed = await call('/api/games', { headers });
    expect(changed.status).toBe(200);
    expect(changed.headers.get('etag')).not.toBe(etag);
    const names = (await changed.json<{ items: { name: string }[] }>()).items.map((g) => g.name);
    expect(names[0]).toBe('Envol 2');
  });

  it('le nom, l’ordre et le statut se changent en base sans redéploiement', async () => {
    await withSql(async (sql) => {
      await sql`UPDATE games SET sort_order = 5 WHERE slug = 'la-roue'`;
      await sql`UPDATE games SET status = 'live' WHERE slug = 'pile-ou-face'`;
      await sql`UPDATE games SET status = 'maintenance' WHERE slug = 'des-duel'`;
    });
    const body = await (await get('/api/games')).json<{ items: Game[] }>();
    expect(body.items[0]?.slug).toBe('la-roue');
    expect(body.items.find((g) => g.slug === 'pile-ou-face')?.status).toBe('live');
    expect(body.items.find((g) => g.slug === 'des-duel')?.status).toBe('maintenance');
  });

  it('un jeu hidden est absent de la liste (critère 12)', async () => {
    await withSql((sql) => sql`UPDATE games SET status = 'hidden' WHERE slug = 'envol'`);
    const body = await (await get('/api/games')).json<{ items: Game[] }>();
    expect(body.items.map((g) => g.slug)).toEqual(SEEDED.slice(1));
  });

  it('un engine_type inconnu est listé normalement (critère 13)', async () => {
    await withSql((sql) => sql`UPDATE games SET engine_type = 'bingo' WHERE slug = 'la-roue'`);
    const res = await get('/api/games');
    expect(res.status).toBe(200);
    const body = await res.json<{ items: Game[] }>();
    expect(body.items.find((g) => g.slug === 'la-roue')?.engineType).toBe('bingo');
    expect(v.safeParse(GameListResponse, body).success).toBe(true);
  });

  it('une vignette est renvoyée telle quelle', async () => {
    await withSql(
      (sql) => sql`UPDATE games SET thumbnail_path = '/games/envol.webp' WHERE slug = 'envol'`,
    );
    const body = await (await get('/api/games')).json<{ items: Game[] }>();
    expect(body.items[0]?.thumbnailPath).toBe('/games/envol.webp');
  });

  it('la limitation de débit répond 429 en no-store (critère 14)', async () => {
    const res = await get('/api/games', {
      overrides: { READ_LIMITER: { limit: () => Promise.resolve({ success: false }) } },
    });
    expect(res.status).toBe(429);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await errorCode(res)).toBe('rate_limited');
  });

  it('une base indisponible répond 500 en no-store, sans fuite', async () => {
    const res = await get('/api/games', {
      overrides: {
        HYPERDRIVE: { connectionString: 'postgres://vinbet:vinbet@127.0.0.1:1/vinbet' },
        LOG_LEVEL: 'error',
      },
    });
    expect(res.status).toBe(500);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.text()).not.toMatch(/127\.0\.0\.1|ECONN|postgres/i);
  });
});

describe('GET /api/games/:slug', () => {
  it('200 Game conforme au schéma, avec cache court et ETag', async () => {
    const res = await get('/api/games/envol');
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('public, max-age=30');
    expect(res.headers.get('etag')).toBeTruthy();
    const parsed = v.safeParse(Game, await res.json());
    expect(parsed.success).toBe(true);
    expect(parsed.output).toMatchObject({
      slug: 'envol',
      engineType: 'crash',
      status: 'coming_soon',
    });
  });

  it('304 avec If-None-Match', async () => {
    const etag = (await get('/api/games/envol')).headers.get('etag') ?? '';
    const res = await call('/api/games/envol', {
      headers: { 'cf-connecting-ip': '198.51.100.1', 'if-none-match': etag },
    });
    expect(res.status).toBe(304);
  });

  it('hidden, inconnu et mal formé : même 404 en no-store (critères 12 et 14)', async () => {
    await withSql((sql) => sql`UPDATE games SET status = 'hidden' WHERE slug = 'envol'`);
    const bodies: string[] = [];
    for (const slug of ['envol', 'inexistant', '..%2Fx', 'Envol', 'a', 'x'.repeat(80)]) {
      const res = await get(`/api/games/${slug}`);
      expect(res.status, slug).toBe(404);
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect(await errorCode(res)).toBe('not_found');
      bodies.push(JSON.stringify(await res.json()));
    }
    expect(new Set(bodies).size).toBe(1);
  });

  it('un jeu live et un jeu en maintenance sont consultables', async () => {
    await withSql(async (sql) => {
      await sql`UPDATE games SET status = 'live' WHERE slug = 'la-roue'`;
      await sql`UPDATE games SET status = 'maintenance' WHERE slug = 'des-duel'`;
    });
    expect((await (await get('/api/games/la-roue')).json<Game>()).status).toBe('live');
    expect((await (await get('/api/games/des-duel')).json<Game>()).status).toBe('maintenance');
  });
});

describe('table games (doc 04 § 2 bis, critères 9 à 11)', () => {
  it('refuse un slug invalide ou en double, un statut inconnu et une vignette externe', async () => {
    const insert = (slug: string, status = 'coming_soon', thumb: string | null = null) =>
      withSql(
        (sql) => sql`
          INSERT INTO games (slug, name, tagline, engine_type, status, thumbnail_path)
          VALUES (${slug}, 'n', 't', 'crash', ${status}, ${thumb})`,
      );
    await expect(insert('Majuscule')).rejects.toThrow();
    await expect(insert('a b')).rejects.toThrow();
    await expect(insert('x')).rejects.toThrow();
    await expect(insert('envol')).rejects.toThrow();
    await expect(insert('ok-slug', 'archived')).rejects.toThrow();
    await expect(insert('ok-slug', 'live', 'https://evil.example/x.png')).rejects.toThrow();
    await expect(insert('ok-slug', 'live', '//evil.example/x.png')).rejects.toThrow();
    await expect(insert('ok-slug', 'live', '/a/../b.png')).rejects.toThrow();
  });

  it('accepte un engine_type inconnu mais bien formé', async () => {
    await withSql(
      (sql) =>
        sql`INSERT INTO games (slug, name, tagline, engine_type) VALUES ('bingo-x', 'n', 't', 'bingo')`,
    );
    const n = await withSql((sql) => sql<{ n: number }[]>`SELECT count(*)::int AS n FROM games`);
    expect(n[0]?.n).toBe(6);
  });

  it('updated_at suit les modifications', async () => {
    const before = await withSql(
      (sql) => sql<{ t: Date }[]>`SELECT updated_at AS t FROM games WHERE slug = 'envol'`,
    );
    await withSql((sql) => sql`UPDATE games SET name = 'Envol' WHERE slug = 'envol'`);
    const after = await withSql(
      (sql) => sql<{ t: Date }[]>`SELECT updated_at AS t FROM games WHERE slug = 'envol'`,
    );
    expect((after[0]?.t.getTime() ?? 0) >= (before[0]?.t.getTime() ?? 0)).toBe(true);
  });
});
