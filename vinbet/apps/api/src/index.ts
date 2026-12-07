import { createApp } from './app.ts';
import type { Env } from './env.ts';
import { runDepositMatching } from './jobs/deposits-matching.ts';
import { runDepositReconcile } from './jobs/deposits-reconcile.ts';
import { runHealthCron } from './jobs/health-cron.ts';
import { runPurge } from './jobs/purge.ts';
import { createLogger } from './lib/logger.ts';
import { processWebhookMessage } from './modules/deposits/consumer.ts';

const app = createApp();

/**
 * Point d'entrée du Worker : `fetch` (PWA + API), `scheduled` (crons).
 * `queue` : consommateur des webhooks SasPay (L4).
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
        break;
      case '0 * * * *':
        ctx.waitUntil(runPurge(env));
        break;
      case '0 3 * * *':
        ctx.waitUntil(runDepositMatching(env));
        break;
      default:
        break;
    }
  },

  async queue(batch, env): Promise<void> {
    const log = createLogger(env.LOG_LEVEL, { job: 'queue', queue: batch.queue });
    for (const message of batch.messages) {
      try {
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
