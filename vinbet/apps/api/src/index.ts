import { createApp } from './app.ts';
import type { Env } from './env.ts';
import { runGameJobs } from './jobs/games.ts';
import { runDepositMatching } from './jobs/deposits-matching.ts';
import { runDepositReconcile } from './jobs/deposits-reconcile.ts';
import { runHealthCron } from './jobs/health-cron.ts';
import { runPurge } from './jobs/purge.ts';
import { runWithdrawalJobs } from './jobs/withdrawals.ts';
import { runWithdrawalMatching } from './jobs/withdrawals-matching.ts';
import { createLogger } from './lib/logger.ts';
import { processWebhookMessage } from './modules/deposits/consumer.ts';
import { processPayoutMessage } from './modules/withdrawals/consumer.ts';

// Durable Object des jeux en temps réel (L6) : doit être exporté par le point d'entrée du Worker.
export { CrashRoom } from './games/crash-room.ts';

const app = createApp();

const PAYOUT_QUEUE_NAME = 'vinbet-payout-orders';

/**
 * Point d'entrée du Worker : `fetch` (PWA + API), `scheduled` (crons).
 * `queue` : consommateur des webhooks SasPay (L4) et des ordres de payout (L5).
 */
export default {
  fetch: app.fetch,

  scheduled(controller, env, ctx): void {
    switch (controller.cron) {
      case '*/5 * * * *':
        ctx.waitUntil(
          runHealthCron(env, (p) => {
            ctx.waitUntil(p);
          }),
        );
        ctx.waitUntil(runDepositReconcile(env));
        ctx.waitUntil(runWithdrawalJobs(env));
        ctx.waitUntil(runGameJobs(env));
        break;
      case '0 * * * *':
        ctx.waitUntil(runPurge(env));
        break;
      case '0 3 * * *':
        ctx.waitUntil(runDepositMatching(env));
        ctx.waitUntil(runWithdrawalMatching(env));
        break;
      default:
        break;
    }
  },

  async queue(batch, env): Promise<void> {
    const log = createLogger(env.LOG_LEVEL, { job: 'queue', queue: batch.queue });
    for (const message of batch.messages) {
      try {
        if (batch.queue === PAYOUT_QUEUE_NAME) {
          // Ordres de retrait (L5) : jamais de perte, jamais de second payout (doc 08 § 22).
          const outcome = await processPayoutMessage(env, message.body, message.attempts);
          if (outcome.action === 'retry') message.retry({ delaySeconds: outcome.delaySeconds });
          else message.ack();
          continue;
        }
        const outcome = await processWebhookMessage(env, message.body, message.attempts);
        if (outcome === 'retry')
          message.retry({ delaySeconds: Math.min(300, 10 * message.attempts) });
        else message.ack();
      } catch (err) {
        log.error('queue.message_failed', { err });
        message.retry({ delaySeconds: 30 });
      }
    }
  },
} satisfies ExportedHandler<Env>;
