/**
 * Type `Env` : bindings, variables et secrets du Worker (doc 14 § 3 et § 4).
 * Chaque lot ajoute ici ce qu'il utilise.
 */

import type { Logger } from './lib/logger.ts';
import type { Sql } from './lib/db.ts';
import type { SessionUser } from './modules/auth/session.ts';

export type AppEnvName = 'local' | 'staging' | 'production';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

/** Message de la file des webhooks (doc 08 § 6). */
export interface WebhookQueueMessage {
  readonly v: 1;
  readonly webhookEventId: string;
  readonly saspayPaymentId: string;
  readonly event: string;
}

/** Message de la file des ordres de payout (L5, doc 08 § 18) : seulement l'identifiant, tout le reste vient de la base. */
export interface PayoutQueueMessage {
  readonly v: 1;
  readonly withdrawalId: string;
}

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
  /** Webhooks SasPay : 600 req / 60 s par IP (L4). */
  readonly WEBHOOK_LIMITER?: RateLimiter;
  readonly DEPOSIT_LIMITER?: RateLimiter;
  /** Routes de retrait (OTP, création, lecture) : 30 req / 60 s par IP (L5). */
  readonly WITHDRAWAL_LIMITER?: RateLimiter;
  /** Ouvertures de WebSocket des jeux (L6) : 30 req / 60 s par IP. */
  readonly GAME_LIMITER?: RateLimiter;
  /** L7 : paris des jeux instantanés et rotation de graine, par IP. */
  readonly BET_LIMITER?: RateLimiter;
  /** Salles des jeux en temps réel (L6) : un Durable Object `CrashRoom` par jeu (`<slug>:main`). Absent : jeu indisponible. */
  readonly CRASH_ROOM?: DurableObjectNamespace;
  /** File des webhooks SasPay authentifiés (L4, doc 08 § 6). Absente = mise en file impossible (500). */
  readonly WEBHOOK_QUEUE?: Queue<WebhookQueueMessage>;
  /** File des ordres de payout (L5, `vinbet-payout-orders`). Absente : le cron envoie lui-même les ordres (jamais de perte). */
  readonly PAYOUT_QUEUE?: Queue<PayoutQueueMessage>;

  // Secrets (wrangler secret / .dev.vars) — doc 14 § 4
  /** ≥ 32 caractères aléatoires : HMAC des codes OTP et hachage des IP. */
  readonly OTP_PEPPER: string;
  /** L7 : clé maître (≥ 32 caractères) dont dérivent les graines serveur des joueurs. Absente ou trop courte : jeux instantanés indisponibles. */
  readonly GAME_SEED_KEY?: string;
  readonly TURNSTILE_SECRET_KEY?: string;
  readonly SMS_PROVIDER_API_KEY?: string;
  /** Clé SasPay de scope PAYIN uniquement (L4) ; la clé PAYOUT n'existe JAMAIS dans le Worker. */
  readonly SASPAY_PAYIN_KEY?: string;
  /** Secret de signature des webhooks SasPay (affiché une seule fois par SasPay). */
  readonly SASPAY_WEBHOOK_SECRET?: string;
  /** Ancien secret, accepté en plus du courant pendant une rotation uniquement. */
  readonly SASPAY_WEBHOOK_SECRET_PREVIOUS?: string;

  /** Clé HMAC des ordres envoyés au relais (≥ 32 caractères) ; la clé SasPay PAYOUT n'est JAMAIS ici (L5). */
  readonly PAYOUT_ORDER_HMAC_KEY?: string;
  /** Jeton de service Cloudflare Access devant le Tunnel du relais (L5). */
  readonly PAYOUT_RELAY_ACCESS_CLIENT_ID?: string;
  readonly PAYOUT_RELAY_ACCESS_CLIENT_SECRET?: string;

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
  /** URL de base de SasPay (live, sandbox ou faux SasPay en local) ; cohérence vérifiée avec APP_ENV. */
  readonly SASPAY_BASE_URL: string;
  /** Domaine de l'e-mail technique exigé par SasPay (`u-<uuid>@<domaine>`, doc 08 § 5.1). */
  readonly SASPAY_CUSTOMER_EMAIL_DOMAIN: string;
  /** URL publique (Cloudflare Access) du relais de payout ; `https`, ou `http://localhost` en local (L5). */
  readonly PAYOUT_RELAY_URL?: string;
  /** Approbation automatique : montant maximal d'un retrait, en XOF (défaut 50 000 ; doc 08 § 26, W-3). */
  readonly WITHDRAWAL_AUTO_APPROVE_MAX?: string;
  /** Approbation automatique : cumul maximal sur 24 h par joueur, en XOF (défaut 100 000). */
  readonly WITHDRAWAL_AUTO_APPROVE_DAILY_MAX?: string;
  /** `true` = nouveaux retraits refusés (`withdrawals_paused`) ; les retraits en cours continuent (W-9). */
  readonly WITHDRAWALS_PAUSED?: string;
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
