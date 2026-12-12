import type { AppEnvName, Env } from '../../env.ts';
import type { Logger } from '../../lib/logger.ts';
import { createSaspayClient } from './client.ts';
import type { SaspayClient } from './types.ts';

export class SaspayConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SaspayConfigError';
  }
}

export const SASPAY_LIVE_BASE = 'https://api.saspay.me/api/v1';
export const SASPAY_SANDBOX_BASE = 'https://sandbox-api.saspay.me/api/v1';

type SaspayEnv = Pick<
  Env,
  'APP_ENV' | 'SASPAY_BASE_URL' | 'SASPAY_PAYIN_KEY' | 'SASPAY_CUSTOMER_EMAIL_DOMAIN'
>;

function normalize(url: string): string {
  return url.trim().replace(/\/+$/, '');
}

/**
 * Cohérence environnement ↔ URL SasPay (doc 08 § 5, doc 13 § V4 ter) : c'est l'URL appelée, pas le
 * préfixe `sk_test_`, qui sépare le sandbox de l'argent réel. Production = live seulement ;
 * staging = sandbox seulement ; local = faux SasPay (localhost) ou sandbox, jamais le live.
 */
export function assertSaspayBaseUrl(appEnv: AppEnvName, baseUrl: string): void {
  const base = normalize(baseUrl);
  if (appEnv === 'production') {
    if (base !== SASPAY_LIVE_BASE)
      throw new SaspayConfigError('SASPAY_BASE_URL doit être le live en production');
    return;
  }
  if (appEnv === 'staging') {
    if (base !== SASPAY_SANDBOX_BASE)
      throw new SaspayConfigError('SASPAY_BASE_URL doit être le sandbox en staging');
    return;
  }
  if (base === SASPAY_LIVE_BASE)
    throw new SaspayConfigError('Le live SasPay est interdit en local');
  let host: string;
  try {
    host = new URL(base).hostname;
  } catch {
    throw new SaspayConfigError('SASPAY_BASE_URL invalide');
  }
  if (host !== 'localhost' && host !== '127.0.0.1' && base !== SASPAY_SANDBOX_BASE) {
    throw new SaspayConfigError('SASPAY_BASE_URL doit être le faux SasPay ou le sandbox en local');
  }
}

/** Client SasPay configuré depuis l'environnement ; lève `SaspayConfigError` si la config est incohérente. */
export function getSaspayClient(env: SaspayEnv, log: Logger): SaspayClient {
  assertSaspayBaseUrl(env.APP_ENV, env.SASPAY_BASE_URL);
  const apiKey = env.SASPAY_PAYIN_KEY;
  if (apiKey === undefined || apiKey === '')
    throw new SaspayConfigError('SASPAY_PAYIN_KEY manquante');
  return createSaspayClient({ baseUrl: normalize(env.SASPAY_BASE_URL), apiKey }, log);
}
