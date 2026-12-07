import type { Env } from '../../env.ts';
import type { Logger } from '../../lib/logger.ts';
import {
  getPayoutRelayClient,
  type PayoutRelayClient,
} from '../../providers/payout-relay/index.ts';

type ClientFactory = (env: Env, log: Logger) => PayoutRelayClient;
let testFactory: ClientFactory | null = null;

/**
 * TESTS UNIQUEMENT : branche le faux relais en processus. Sans effet hors `APP_ENV=local` ;
 * `null` rétablit le comportement normal.
 */
export function setPayoutRelayClientFactoryForTests(factory: ClientFactory | null): void {
  testFactory = factory;
}

export function relayClientFor(env: Env, log: Logger): PayoutRelayClient {
  if (testFactory !== null && env.APP_ENV === 'local') return testFactory(env, log);
  return getPayoutRelayClient(env, log);
}
