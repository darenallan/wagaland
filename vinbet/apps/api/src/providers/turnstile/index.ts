import type { Env } from '../../env.ts';
import { ConfigError } from '../sms/index.ts';

/** Vérification anti-bot (doc 06 § 4). */
export interface TurnstileVerifier {
  verify(token: string, ip: string): Promise<boolean>;
}

/** Jeton factice accepté par le faux vérificateur (local et tests). */
export const FAKE_TURNSTILE_OK_TOKEN = 'XXXX.DUMMY.TOKEN.XXXX';

export const fakeTurnstile: TurnstileVerifier = {
  verify: (token) => Promise.resolve(token === FAKE_TURNSTILE_OK_TOKEN),
};

const SITEVERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

/** Appelle l'API Cloudflare. ÉCHEC FERMÉ : toute erreur réseau ou réponse inattendue = `false`. */
export function cloudflareTurnstile(
  secret: string,
  fetchImpl: typeof fetch = fetch,
): TurnstileVerifier {
  return {
    async verify(token, ip) {
      try {
        const body = new URLSearchParams({ secret, response: token });
        if (ip !== 'unknown') body.set('remoteip', ip);
        const res = await fetchImpl(SITEVERIFY_URL, { method: 'POST', body });
        if (!res.ok) return false;
        const data = await res.json<{ success?: unknown }>();
        return data.success === true;
      } catch {
        return false;
      }
    },
  };
}

export function getTurnstile(
  env: Pick<Env, 'APP_ENV' | 'TURNSTILE_PROVIDER' | 'TURNSTILE_SECRET_KEY'>,
): TurnstileVerifier {
  if (env.TURNSTILE_PROVIDER === 'fake') {
    if (env.APP_ENV !== 'local')
      throw new ConfigError('TURNSTILE_PROVIDER=fake est interdit hors APP_ENV=local');
    return fakeTurnstile;
  }
  if (!env.TURNSTILE_SECRET_KEY) throw new ConfigError('TURNSTILE_SECRET_KEY manquant');
  return cloudflareTurnstile(env.TURNSTILE_SECRET_KEY);
}
