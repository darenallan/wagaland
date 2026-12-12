import type { Env } from '../../env.ts';
import type { Logger } from '../../lib/logger.ts';
import { createPayoutRelayClient } from './client.ts';
import type { PayoutRelayClient } from './types.ts';

export class PayoutRelayConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PayoutRelayConfigError';
  }
}

type RelayEnv = Pick<
  Env,
  | 'APP_ENV'
  | 'PAYOUT_RELAY_URL'
  | 'PAYOUT_ORDER_HMAC_KEY'
  | 'PAYOUT_RELAY_ACCESS_CLIENT_ID'
  | 'PAYOUT_RELAY_ACCESS_CLIENT_SECRET'
>;

/** `https` partout, sauf `http://localhost` en local (faux relais). */
export function assertRelayUrl(appEnv: Env['APP_ENV'], url: string): string {
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    throw new PayoutRelayConfigError('PAYOUT_RELAY_URL invalide');
  }
  const local = appEnv === 'local' && ['localhost', '127.0.0.1'].includes(parsed.hostname);
  if (parsed.protocol !== 'https:' && !(local && parsed.protocol === 'http:'))
    throw new PayoutRelayConfigError('PAYOUT_RELAY_URL doit être en https');
  if (
    parsed.username !== '' ||
    parsed.password !== '' ||
    parsed.search !== '' ||
    parsed.hash !== ''
  )
    throw new PayoutRelayConfigError(
      'PAYOUT_RELAY_URL ne doit contenir ni identifiants ni requête',
    );
  return parsed.toString().replace(/\/+$/, '');
}

/** Client du relais depuis l'environnement ; lève `PayoutRelayConfigError` si la configuration est incomplète. */
export function getPayoutRelayClient(env: RelayEnv, log: Logger): PayoutRelayClient {
  const { PAYOUT_RELAY_URL, PAYOUT_ORDER_HMAC_KEY, PAYOUT_RELAY_ACCESS_CLIENT_ID } = env;
  const secret = env.PAYOUT_RELAY_ACCESS_CLIENT_SECRET;
  if (
    PAYOUT_RELAY_URL === undefined ||
    PAYOUT_RELAY_URL === '' ||
    PAYOUT_ORDER_HMAC_KEY === undefined ||
    PAYOUT_ORDER_HMAC_KEY.length < 32 ||
    PAYOUT_RELAY_ACCESS_CLIENT_ID === undefined ||
    PAYOUT_RELAY_ACCESS_CLIENT_ID === '' ||
    secret === undefined ||
    secret === ''
  ) {
    throw new PayoutRelayConfigError('configuration du relais de payout incomplète');
  }
  return createPayoutRelayClient(
    {
      baseUrl: assertRelayUrl(env.APP_ENV, PAYOUT_RELAY_URL),
      hmacKey: PAYOUT_ORDER_HMAC_KEY,
      accessClientId: PAYOUT_RELAY_ACCESS_CLIENT_ID,
      accessClientSecret: secret,
    },
    log,
  );
}
