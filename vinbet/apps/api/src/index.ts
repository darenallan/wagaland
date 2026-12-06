import { createApp } from './app.ts';
import type { Env } from './env.ts';
import { runHealthCron } from './jobs/health-cron.ts';
import { runPurge } from './jobs/purge.ts';

const app = createApp();

/**
 * Point d'entrée du Worker : `fetch` (PWA + API), `scheduled` (crons).
 * `queue` s'ajoutera en L4 (consommateurs de files).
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
        break;
      case '0 * * * *':
        ctx.waitUntil(runPurge(env));
        break;
      default:
        break;
    }
  },
} satisfies ExportedHandler<Env>;
