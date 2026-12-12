import * as v from 'valibot';
import { WITHDRAWAL_SEND_RETRY_DELAYS_SECONDS } from '@vinbet/shared/limits';
import type { Env } from '../../env.ts';
import { closeSql, createSql } from '../../lib/db.ts';
import { createLogger } from '../../lib/logger.ts';
import { markWithdrawalUnknown, sendWithdrawal } from './send.ts';
import { relayClientFor } from './relay.ts';

const Message = v.object({ v: v.literal(1), withdrawalId: v.pipe(v.string(), v.uuid()) });

export type PayoutConsumerOutcome =
  { readonly action: 'ack' } | { readonly action: 'retry'; readonly delaySeconds: number };

/**
 * Consommateur de la file `vinbet-payout-orders` (doc 08 § 22) : IDEMPOTENT (rejouer un message ne crée jamais un
 * second payout : même `orderId`, même clé d'idempotence, journal du relais). Incertain → nouvel essai après
 * 10 s, 30 s, 2 min, 5 min, 10 min, 30 min ; ensuite `UNKNOWN` (argent bloqué), repris toutes les 30 min par le cron.
 */
export async function processPayoutMessage(
  env: Env,
  raw: unknown,
  attempt: number,
): Promise<PayoutConsumerOutcome> {
  const log = createLogger(env.LOG_LEVEL, { job: 'payout-consumer' });
  const parsed = v.safeParse(Message, raw);
  if (!parsed.success) {
    log.error('payout.bad_message');
    return { action: 'ack' }; // un message mal formé ne se corrigera pas en réessayant
  }
  const { withdrawalId } = parsed.output;
  const sql = createSql(env);
  try {
    const relay = relayClientFor(env, log);
    const result = await sendWithdrawal({ sql, env, log, relay }, withdrawalId);
    if (result === 'done') return { action: 'ack' };
    const delay = WITHDRAWAL_SEND_RETRY_DELAYS_SECONDS[attempt - 1];
    if (delay === undefined) {
      await markWithdrawalUnknown(sql, withdrawalId);
      log.error('withdrawal.unknown', { withdrawalId });
      return { action: 'ack' };
    }
    return { action: 'retry', delaySeconds: delay };
  } finally {
    await closeSql(sql);
  }
}
