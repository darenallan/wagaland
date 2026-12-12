import {
  WITHDRAWAL_STALE_HELD_HOURS,
  WITHDRAWAL_UNKNOWN_RETRY_MINUTES,
} from '@vinbet/shared/limits';
import type { Env } from '../env.ts';
import { closeSql, createSql } from '../lib/db.ts';
import { createLogger } from '../lib/logger.ts';
import { enqueueWithdrawal } from '../modules/withdrawals/create.ts';
import { relayClientFor } from '../modules/withdrawals/relay.ts';
import { reviewStuckWithdrawals, sendWithdrawal } from '../modules/withdrawals/send.ts';
import { settleWithdrawal } from '../modules/withdrawals/settle.ts';
import type { WithdrawalDeps } from '../modules/withdrawals/model.ts';

export interface WithdrawalJobReport {
  readonly enqueued: number;
  readonly sentInline: number;
  readonly verified: number;
  readonly settled: number;
  readonly review: number;
  readonly staleHeld: number;
}

const BATCH = 50;

/**
 * Cron `*\/5 * * * *` des retraits (doc 08 § 23) :
 *  (a) outbox : `APPROVED` jamais mis en file, ou sans envoi depuis 10 min → file (sans file : envoi direct) ;
 *  (b) `PENDING` de plus de 3 min, vérifié au plus tous les 3 min, via le relais ;
 *  (c) reprise des `SENDING` restés en plan (10 min) et des `UNKNOWN` (toutes les 30 min) ;
 *  (d) `SENDING`/`UNKNOWN` sans payout depuis plus de 24 h → `REVIEW` ;
 *  (e) alerte `withdrawal.stale_held` : `HELD` depuis plus de 72 h.
 * Toute erreur d'un retrait est journalisée et n'arrête pas les autres.
 */
export async function runWithdrawalJobs(env: Env): Promise<WithdrawalJobReport | null> {
  const log = createLogger(env.LOG_LEVEL, { job: 'withdrawal-cron' });
  const sql = createSql(env);
  try {
    let deps: WithdrawalDeps;
    try {
      deps = { sql, env, log, relay: relayClientFor(env, log) };
    } catch (err) {
      log.error('withdrawal.relay_config_invalid', { err });
      return null;
    }

    let enqueued = 0;
    let sentInline = 0;
    const toSend = await sql<{ id: string }[]>`
      SELECT id FROM withdrawals
       WHERE (status = 'APPROVED' AND (enqueued_at IS NULL OR enqueued_at < now() - interval '10 minutes'))
          OR (status = 'SENDING' AND saspay_payout_id IS NULL
              AND last_attempt_at < now() - interval '10 minutes'
              AND (enqueued_at IS NULL OR enqueued_at < now() - interval '10 minutes'))
          OR (status = 'UNKNOWN' AND last_attempt_at < now() - make_interval(mins => ${WITHDRAWAL_UNKNOWN_RETRY_MINUTES}))
       ORDER BY approved_at LIMIT ${BATCH}`;
    for (const { id } of toSend) {
      try {
        if (await enqueueWithdrawal(env, sql, log, id)) {
          enqueued += 1;
        } else if (env.PAYOUT_QUEUE === undefined) {
          await sendWithdrawal(deps, id);
          sentInline += 1;
        }
      } catch (err) {
        log.error('withdrawal.cron_send_failed', { withdrawalId: id, err });
      }
    }

    let settled = 0;
    const toVerify = await sql<{ id: string }[]>`
      SELECT id FROM withdrawals
       WHERE status = 'PENDING'
         AND updated_at < now() - interval '3 minutes'
         AND (last_verified_at IS NULL OR last_verified_at < now() - interval '3 minutes')
       ORDER BY created_at LIMIT ${BATCH}`;
    for (const { id } of toVerify) {
      try {
        if ((await settleWithdrawal(deps, id, { force: true })).changed) settled += 1;
      } catch (err) {
        log.error('withdrawal.cron_verify_failed', { withdrawalId: id, err });
      }
    }

    const review = await reviewStuckWithdrawals(sql);
    for (const id of review)
      log.error('withdrawal.review', { withdrawalId: id, reason: 'stuck_unknown' });

    const [stale] = await sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM withdrawals
       WHERE status = 'HELD' AND created_at < now() - make_interval(hours => ${WITHDRAWAL_STALE_HELD_HOURS})`;
    if ((stale?.n ?? 0) > 0) log.error('withdrawal.stale_held', { count: stale?.n ?? 0 });

    const report: WithdrawalJobReport = {
      enqueued,
      sentInline,
      verified: toVerify.length,
      settled,
      review: review.length,
      staleHeld: stale?.n ?? 0,
    };
    log.info('withdrawal.cron', { ...report });
    return report;
  } catch (err) {
    log.error('withdrawal.cron_failed', { err });
    return null;
  } finally {
    await closeSql(sql);
  }
}
