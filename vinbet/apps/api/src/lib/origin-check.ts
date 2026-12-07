import { createMiddleware } from 'hono/factory';
import type { HonoEnv } from '../env.ts';
import { AppError } from './errors.ts';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** Routes de mutation dispensées du contrôle d'origine (appelées par un serveur tiers). */
const EXEMPT_PATHS: readonly string[] = [
  // Webhook SasPay (L4) : appelé par leur serveur, protégé par signature HMAC et non par l'origine (doc 13 § 3).
  '/api/webhooks/saspay',
];

function normalizeOrigin(value: string): string {
  return value.trim().replace(/\/+$/, '');
}

/**
 * Anti-CSRF (doc 02 § 5) : toute mutation exige un `Origin` strictement égal à l'origine du site.
 * Un `Origin` absent est refusé (un navigateur l'envoie toujours sur un POST cross-site ou fetch).
 */
export const originCheck = createMiddleware<HonoEnv>(async (c, next) => {
  if (!SAFE_METHODS.has(c.req.method) && !EXEMPT_PATHS.includes(c.req.path)) {
    const origin = c.req.header('Origin');
    if (origin === undefined || normalizeOrigin(origin) !== normalizeOrigin(c.env.APP_ORIGIN)) {
      throw new AppError('origin_forbidden');
    }
  }
  await next();
});
