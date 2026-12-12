import * as v from 'valibot';
import type { Env, WebhookQueueMessage } from '../../env.ts';
import { closeSql, createSql } from '../../lib/db.ts';
import { createLogger } from '../../lib/logger.ts';
import { saspayClientFor } from './client.ts';
import { relayClientFor } from '../withdrawals/relay.ts';
import { settleWithdrawal } from '../withdrawals/settle.ts';
import { settleDeposit } from './settle.ts';

const Message = v.object({
  v: v.literal(1),
  webhookEventId: v.pipe(v.string(), v.uuid()),
  saspayPaymentId: v.pipe(v.string(), v.uuid()),
  event: v.string(),
});

/** Au bout de ce nombre d'essais sans dépôt correspondant, le paiement n'est pas à nous (doc 08 § 6). */
const UNKNOWN_PAYMENT_AFTER_ATTEMPTS = 5;

export type ConsumerOutcome = 'ack' | 'retry';

/**
 * Consommateur de la file des webhooks (doc 08 § 6) : IDEMPOTENT. Le contenu du webhook est ignoré :
 * on cherche le dépôt par l'identifiant de paiement puis `settleDeposit` interroge `/verify/`.
 */
export async function processWebhookMessage(
  env: Env,
  raw: unknown,
  attempt: number,
): Promise<ConsumerOutcome> {
  const log = createLogger(env.LOG_LEVEL, { job: 'webhook-consumer' });
  const parsed = v.safeParse(Message, raw);
  if (!parsed.success) {
    log.error('webhook.bad_message');
    return 'ack'; // un message mal formé ne se corrigera pas en réessayant
  }
  const message: WebhookQueueMessage = parsed.output;
  const sql = createSql(env);
  try {
    const rows = await sql<{ id: string }[]>`
      SELECT id FROM deposits WHERE saspay_payment_id = ${message.saspayPaymentId}`;
    const deposit = rows[0];
    if (!deposit) {
      // Pas un dépôt : c'est peut-être un payout (retrait). Le webhook reste un simple signal (doc 08 § 22).
      const payouts = await sql<{ id: string }[]>`
        SELECT id FROM withdrawals WHERE saspay_payout_id = ${message.saspayPaymentId}`;
      const withdrawal = payouts[0];
      if (withdrawal) {
        const result = await settleWithdrawal(
          { sql, env, log, relay: relayClientFor(env, log) },
          withdrawal.id,
          { force: true },
        );
        if (result.providerError) return 'retry';
        await sql`
          UPDATE webhook_events SET processed_at = now(), outcome = ${result.changed ? 'settled' : 'ignored'}
           WHERE id = ${message.webhookEventId}`;
        return 'ack';
      }
      if (attempt < UNKNOWN_PAYMENT_AFTER_ATTEMPTS) return 'retry';
      await sql`
        UPDATE webhook_events SET processed_at = now(), outcome = 'unknown_payment'
         WHERE id = ${message.webhookEventId}`;
      log.warn('webhook.unknown_payment');
      return 'ack';
    }
    const result = await settleDeposit(
      { sql, env, log, client: saspayClientFor(env, log) },
      deposit.id,
      { force: true },
    );
    if (result.providerError) return 'retry';
    await sql`
      UPDATE webhook_events SET processed_at = now(), outcome = ${result.changed ? 'settled' : 'ignored'}
       WHERE id = ${message.webhookEventId}`;
    return 'ack';
  } finally {
    await closeSql(sql);
  }
}
