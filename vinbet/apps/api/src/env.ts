/**
 * Type `Env` : bindings, variables et secrets du Worker (doc 14 § 3 et § 4).
 * Chaque lot ajoute ici ce qu'il utilise.
 */

import type { Logger } from './lib/logger.ts';
import type { Sql } from './lib/db.ts';
import type { SessionUser } from './modules/auth/session.ts';

export type AppEnvName = 'local' | 'staging' | 'production';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface RateLimiter {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

export interface Env {
  // Bindings
  readonly HYPERDRIVE: { readonly connectionString: string };
  readonly ASSETS: { fetch(request: Request): Promise<Response> };
  /** Absents hors Cloudflare (tests) : la limitation est alors ignorée. */
  readonly HEALTH_LIMITER?: RateLimiter;
  /** Routes d'authentification sensibles (otp/start, otp/verify, PATCH /me, logout) : 20 req / 60 s par IP. */
  readonly AUTH_LIMITER?: RateLimiter;
  /** Lectures d'authentification (GET /me, preselect) : 120 req / 60 s par IP. */
  readonly READ_LIMITER?: RateLimiter;

  // Secrets (wrangler secret / .dev.vars) — doc 14 § 4
  /** ≥ 32 caractères aléatoires : HMAC des codes OTP et hachage des IP. */
  readonly OTP_PEPPER: string;
  readonly TURNSTILE_SECRET_KEY?: string;
  readonly SMS_PROVIDER_API_KEY?: string;

  // Variables (wrangler.jsonc)
  readonly APP_ENV: AppEnvName;
  readonly APP_ORIGIN: string;
  readonly LOG_LEVEL: LogLevel;
  /** SHA du commit déployé ; `dev` en local. */
  readonly APP_VERSION: string;
  /** Interrupteur d'arrêt de l'A/B des thèmes (doc brand 07 § « À faire ») : `off` force « encre ». */
  readonly THEME_AB?: 'on' | 'off';
  /** `fake` uniquement si APP_ENV=local (refusé ailleurs). Le fournisseur réel arrive avec I-08. */
  readonly SMS_PROVIDER: string;
  /** `fake` uniquement si APP_ENV=local ; sinon `cloudflare`. */
  readonly TURNSTILE_PROVIDER: 'fake' | 'cloudflare';
  /** Durée de mise en cache du résultat de santé, en ms (défaut 2000 ; 0 = désactivé). */
  readonly HEALTH_CACHE_TTL_MS?: string;
}

export interface AppVariables {
  requestId: string;
  logger: Logger;
  /** Connexion PostgreSQL de la requête (routes qui en ont besoin), fermée en fin de requête. */
  sql: Sql;
  /** Posé par `requireSession`. */
  auth: SessionUser;
}

export interface HonoEnv {
  Bindings: Env;
  Variables: AppVariables;
}
