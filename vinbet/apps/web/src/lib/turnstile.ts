/**
 * Configuration Turnstile côté navigateur (doc 06 § 4).
 * - `fake` : local et tests seulement ; jeton factice accepté par le faux vérificateur de l'API
 *   (refusé hors `APP_ENV=local`). Par défaut en `vite dev`.
 * - `cloudflare` : vrai widget. Clé de site : `PUBLIC_TURNSTILE_SITE_KEY` (I-09 pour staging/prod).
 */
export const FAKE_TURNSTILE_TOKEN = 'XXXX.DUMMY.TOKEN.XXXX';

export type TurnstileMode = 'fake' | 'cloudflare';

export function turnstileMode(): TurnstileMode {
  const explicit = import.meta.env.VITE_TURNSTILE_MODE;
  if (explicit === 'fake' || explicit === 'cloudflare') return explicit;
  return import.meta.env.DEV ? 'fake' : 'cloudflare';
}

/** Clé de test Cloudflare (toujours valide) tant que la vraie clé n'est pas fournie (I-09 : <a-completer>). */
const CLOUDFLARE_TEST_SITE_KEY = '1x00000000000000000000AA';

export function turnstileSiteKey(): string {
  const key = import.meta.env.PUBLIC_TURNSTILE_SITE_KEY;
  return typeof key === 'string' && key !== '' ? key : CLOUDFLARE_TEST_SITE_KEY;
}

export const TURNSTILE_SCRIPT_URL =
  'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
