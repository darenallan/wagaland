import type { Env } from '../env.ts';
import { closeSql, createSql } from '../lib/db.ts';
import { createLogger } from '../lib/logger.ts';

/**
 * Cron horaire `0 * * * *` (doc 14 § 3, doc 04) : purge des défis OTP de plus de 24 h
 * (fenêtre des délais progressifs) et des sessions expirées ou révoquées depuis plus de 7 jours.
 * et (L4) des traces de webhooks SasPay (`webhook_events`) de plus de 90 jours, qui ne servent qu'au
 * dédoublonnage. `audit_log` et `deposits` ne sont jamais purgés automatiquement.
 */
export async function runPurge(
  env: Env,
): Promise<{ otp: number; sessions: number; webhooks: number } | null> {
  const log = createLogger(env.LOG_LEVEL, { job: 'purge' });
  const sql = createSql(env);
  try {
    // Un défi rattaché à un retrait est conservé : c'est la preuve du code step-up (clé étrangère).
    const otp = await sql`
      DELETE FROM otp_challenges o
       WHERE o.created_at < now() - interval '24 hours'
         AND NOT EXISTS (SELECT 1 FROM withdrawals w WHERE w.otp_challenge_id = o.id)`;
    const sessions = await sql`
      DELETE FROM sessions
       WHERE absolute_expires_at < now() - interval '7 days'
          OR revoked_at < now() - interval '7 days'`;
    const webhooks = await sql`
      DELETE FROM webhook_events WHERE received_at < now() - interval '90 days'`;
    log.info('purge.done', { otp: otp.count, sessions: sessions.count, webhooks: webhooks.count });
    return { otp: otp.count, sessions: sessions.count, webhooks: webhooks.count };
  } catch (err) {
    log.error('purge.failed', { err });
    return null;
  } finally {
    await closeSql(sql);
  }
}
