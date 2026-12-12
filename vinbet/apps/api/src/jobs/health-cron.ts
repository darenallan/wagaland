import type { Env } from '../env.ts';
import { createLogger } from '../lib/logger.ts';
import { checkDatabase } from '../modules/health/service.ts';

/**
 * Cron toutes les 5 minutes (doc 14 § 3) : contrôle de santé interne.
 * Un échec produit un log `error`, qui déclenchera l'alerte en production (L9).
 * La réconciliation des dépôts/retraits `PENDING` s'ajoutera ici en L4.
 */
export async function runHealthCron(
  env: Env,
  waitUntil: (p: Promise<unknown>) => void,
): Promise<boolean> {
  const log = createLogger(env.LOG_LEVEL, { job: 'health-cron' });
  const ok = await checkDatabase(env, log, waitUntil);
  if (ok) log.debug('health.cron_ok');
  return ok;
}
