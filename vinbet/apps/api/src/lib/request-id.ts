import { createMiddleware } from 'hono/factory';
import type { HonoEnv } from '../env.ts';

const CF_RAY = /^[0-9a-f]{16}-[A-Z]{3}$/;

/**
 * Identifiant de requête : repris de `cf-ray` s'il a le bon format, sinon généré.
 * On n'accepte JAMAIS un `X-Request-Id` fourni par le client (injection dans les logs).
 */
export function resolveRequestId(headers: Headers): string {
  const ray = headers.get('cf-ray');
  return ray !== null && CF_RAY.test(ray) ? ray : crypto.randomUUID();
}

export const requestId = createMiddleware<HonoEnv>(async (c, next) => {
  const id = resolveRequestId(c.req.raw.headers);
  c.set('requestId', id);
  await next();
  c.header('X-Request-Id', id);
});
