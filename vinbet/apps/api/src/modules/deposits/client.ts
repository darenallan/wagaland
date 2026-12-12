import type { Env } from '../../env.ts';
import type { Logger } from '../../lib/logger.ts';
import { getSaspayClient, type SaspayClient } from '../../providers/saspay/index.ts';

type ClientFactory = (env: Env, log: Logger) => SaspayClient;
let testFactory: ClientFactory | null = null;

/**
 * TESTS UNIQUEMENT : remplace le client HTTP par un faux en mémoire (ou le faux SasPay branché sur
 * `fetch`). Sans effet hors `APP_ENV=local` ; `null` rétablit le comportement normal.
 */
export function setSaspayClientFactoryForTests(factory: ClientFactory | null): void {
  testFactory = factory;
}

export function saspayClientFor(env: Env, log: Logger): SaspayClient {
  if (testFactory !== null && env.APP_ENV === 'local') return testFactory(env, log);
  return getSaspayClient(env, log);
}
