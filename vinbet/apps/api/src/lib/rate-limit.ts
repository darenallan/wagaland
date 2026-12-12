import { createMiddleware } from 'hono/factory';
import type { HonoEnv, RateLimiter } from '../env.ts';
import { clientIp } from './client-ip.ts';
import { AppError } from './errors.ts';

/**
 * Limitation de débit par IP via le binding Cloudflare (doc 05 § 1). Le binding est absent hors
 * Cloudflare (tests) : la limitation est alors ignorée, sauf si le test en fournit un.
 */
export function rateLimit(pick: (env: HonoEnv['Bindings']) => RateLimiter | undefined) {
  return createMiddleware<HonoEnv>(async (c, next) => {
    const limiter = pick(c.env);
    if (limiter) {
      const { success } = await limiter.limit({ key: clientIp(c) });
      if (!success) throw new AppError('rate_limited', { details: { retryAfterSeconds: 60 } });
    }
    await next();
  });
}

export const authLimit = rateLimit((env) => env.AUTH_LIMITER);
export const readLimit = rateLimit((env) => env.READ_LIMITER);
export const depositLimit = rateLimit((env) => env.DEPOSIT_LIMITER);
export const withdrawalLimit = rateLimit((env) => env.WITHDRAWAL_LIMITER);
export const gameLimit = rateLimit((env) => env.GAME_LIMITER);
export const betLimit = rateLimit((env) => env.BET_LIMITER);
