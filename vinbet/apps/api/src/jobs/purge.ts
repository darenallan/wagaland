import type { Env } from '../env.ts';
import { closeSql, createSql } from '../lib/db.ts';
import { createLogger } from '../lib/logger.ts';

/**
 * Cron horaire `0 * * * *` (doc 14 § 3, doc 04) : purge des défis OTP de plus de 24 h
 * (fenêtre des délais progressifs) et des sessions expirées ou révoquées depuis plus de 7 jours.
 * `audit_log` n'est jamais purgé automatiquement.
 */
export async function runPurge(env: Env): Promise<{ otp: number; sessions: number } | null> {
  const log = createLogger(env.LOG_LEVEL, { job: 'purge' });
  const sql = createSql(env);
  try {
    const otp =
      await sql`DELETE FROM otp_challenges WHERE created_at < now() - interval '24 hours'`;
    const sessions = await sql`
      DELETE FROM sessions
       WHERE absolute_expires_at < now() - interval '7 days'
          OR revoked_at < now() - interval '7 days'`;
    log.info('purge.done', { otp: otp.count, sessions: sessions.count });
    return { otp: otp.count, sessions: sessions.count };
  } catch (err) {
    log.error('purge.failed', { err });
    return null;
  } finally {
    await closeSql(sql);
  }
}
