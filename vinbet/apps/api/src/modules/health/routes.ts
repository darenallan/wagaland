import { Hono } from 'hono';
import type { HonoEnv } from '../../env.ts';
import { AppError } from '../../lib/errors.ts';
import { getHealth } from './service.ts';

export const healthRoutes = new Hono<HonoEnv>();

/**
 * `GET /api/health` (public, limité en débit) — doc 14 § 7.
 * Aucun détail interne : ni message SQL, ni hôte, ni version de base.
 */
healthRoutes.get('/', async (c) => {
  const limiter = c.env.HEALTH_LIMITER;
  if (limiter) {
    const key = c.req.header('cf-connecting-ip') ?? 'unknown';
    const { success } = await limiter.limit({ key });
    if (!success) {
      throw new AppError('rate_limited', { details: { retryAfterSeconds: 60 } });
    }
  }

  const log = c.get('logger');
  const report = await getHealth(c.env, log, (p) => c.executionCtx.waitUntil(p));

  if (report.ok) {
    return c.json({ status: 'ok', db: 'ok', version: c.env.APP_VERSION });
  }
  return c.json({ status: 'degraded', db: 'down' }, 503);
});
