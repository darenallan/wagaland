/**
 * Type `Env` : bindings, variables et secrets du Worker (doc 14 § 3 et § 4).
 * Chaque lot ajoute ici ce qu'il utilise.
 */

import type { Logger } from './lib/logger.ts';

export type AppEnvName = 'local' | 'staging' | 'production';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface RateLimiter {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

export interface Env {
  // Bindings
  readonly HYPERDRIVE: { readonly connectionString: string };
  readonly ASSETS: { fetch(request: Request): Promise<Response> };
  /** Absent hors Cloudflare (tests) : la limitation est alors ignorée. */
  readonly HEALTH_LIMITER?: RateLimiter;

  // Variables (wrangler.jsonc)
  readonly APP_ENV: AppEnvName;
  readonly APP_ORIGIN: string;
  readonly LOG_LEVEL: LogLevel;
  /** SHA du commit déployé ; `dev` en local. */
  readonly APP_VERSION: string;
  /** Interrupteur d'arrêt de l'A/B des thèmes (doc brand 07 § « À faire ») : `off` force « encre ». */
  readonly THEME_AB?: 'on' | 'off';
  /** Durée de mise en cache du résultat de santé, en ms (défaut 2000 ; 0 = désactivé). */
  readonly HEALTH_CACHE_TTL_MS?: string;
}

export interface AppVariables {
  requestId: string;
  logger: Logger;
}

export interface HonoEnv {
  Bindings: Env;
  Variables: AppVariables;
}
