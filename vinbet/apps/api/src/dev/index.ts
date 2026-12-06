import { Hono } from 'hono';
import type { HonoEnv } from '../env.ts';

/**
 * Routes réservées à `APP_ENV=local` (doc 14 § 1). Ce module n'est JAMAIS chargé ailleurs :
 * `app.ts` l'importe dynamiquement, après avoir vérifié `APP_ENV`.
 * Les lots suivants y ajoutent par exemple `GET /api/_dev/last-otp` (L1).
 */
export const devRoutes = new Hono<HonoEnv>();

devRoutes.get('/ping', (c) => c.json({ pong: true, env: c.env.APP_ENV }));
