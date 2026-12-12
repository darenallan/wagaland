import type { Env } from '../env.ts';
import { closeSql, createSql } from '../lib/db.ts';
import { createLogger } from '../lib/logger.ts';
import { writeAudit } from '../modules/audit/audit.ts';
import { relayClientFor } from '../modules/withdrawals/relay.ts';
import { settleWithdrawal } from '../modules/withdrawals/settle.ts';

export interface WithdrawalMatchingReport {
  readonly checked: number;
  readonly settled: number;
  readonly mismatches: number;
  readonly reviews: number;
}

const WINDOW_HOURS = 48;

/**
 * Rapprochement quotidien des retraits (cron `0 3 * * *`, doc 08 § 23), via le relais (`/verify/` de chaque payout) :
 *  1. `PENDING` : `settleWithdrawal` (règlement ou libération par la voie normale) ;
 *  2. `PAID` dont SasPay ne dit pas `SUCCESS` → alerte `withdrawal.mismatch` (aucune écriture) ;
 *  3. `FAILED` alors que SasPay dit `SUCCESS` → `REVIEW` + alerte (l'argent a été rendu à tort : correction manuelle, DF-30).
 * Les invariants du grand livre (I6a) sont vérifiés par le rapprochement des dépôts, au même passage.
 */
export async function runWithdrawalMatching(env: Env): Promise<WithdrawalMatchingReport | null> {
  const log = createLogger(env.LOG_LEVEL, { job: 'withdrawal-matching' });
  const sql = createSql(env);
  try {
    const relay = relayClientFor(env, log);
    const deps = { sql, env, log, relay };
    const rows = await sql<
      { id: string; status: string; saspay_payout_id: string; amount: number }[]
    >`
      SELECT id, status, saspay_payout_id, amount FROM withdrawals
       WHERE saspay_payout_id IS NOT NULL
         AND (status IN ('PENDING', 'REVIEW')
              OR (status IN ('PAID', 'FAILED') AND created_at >= now() - make_interval(hours => ${WINDOW_HOURS})))
       ORDER BY created_at LIMIT 500`;
    let settled = 0;
    let mismatches = 0;
    let reviews = 0;
    for (const row of rows) {
      try {
        if (row.status === 'PENDING') {
          if ((await settleWithdrawal(deps, row.id, { force: true })).changed) settled += 1;
          continue;
        }
        if (row.status === 'REVIEW') continue;
        const verified = await relay.verifyPayout(row.saspay_payout_id);
        if (verified.outcome !== 'verified') continue;
        if (row.status === 'PAID' && verified.status !== 'SUCCESS') {
          mismatches += 1;
          log.error('withdrawal.mismatch', {
            withdrawalId: row.id,
            providerStatus: verified.status,
          });
        } else if (row.status === 'FAILED' && verified.status === 'SUCCESS') {
          const moved = await sql.begin(async (q) => {
            const done = await q`
              UPDATE withdrawals SET status = 'REVIEW', reason = 'late_success_after_failure'
               WHERE id = ${row.id} AND status = 'FAILED' RETURNING id`;
            if (done.length === 0) return false;
            await writeAudit(q, {
              actorType: 'system',
              action: 'withdrawal.review',
              subjectType: 'withdrawal',
              subjectId: row.id,
              metadata: { reason: 'late_success_after_failure', amount: row.amount },
            });
            return true;
          });
          if (moved) {
            reviews += 1;
            log.error('withdrawal.review', {
              withdrawalId: row.id,
              reason: 'late_success_after_failure',
            });
          }
        }
      } catch (err) {
        log.error('withdrawal.matching_failed', { withdrawalId: row.id, err });
      }
    }
    const report = { checked: rows.length, settled, mismatches, reviews };
    log.info('withdrawal.matching', report);
    return report;
  } catch (err) {
    log.error('withdrawal.matching_failed', { err });
    return null;
  } finally {
    await closeSql(sql);
  }
}
