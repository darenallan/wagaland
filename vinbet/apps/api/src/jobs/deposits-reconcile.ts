import type { Env } from '../env.ts';
import { closeSql, createSql } from '../lib/db.ts';
import { createLogger } from '../lib/logger.ts';
import { saspayClientFor } from '../modules/deposits/client.ts';
import {
  failDeposit,
  initiateWithProvider,
  needsPrepaymentOtp,
  type DepositDeps,
} from '../modules/deposits/initiate.ts';
import { depositColumns, type DepositRow } from '../modules/deposits/model.ts';
import { settleDeposit } from '../modules/deposits/settle.ts';

export interface ReconcileReport {
  readonly settled: number;
  readonly changed: number;
  readonly initiatingReplayed: number;
  readonly initiatingFailed: number;
}

const BATCH = 50;

/**
 * Réconciliation des dépôts (cron toutes les 5 minutes, doc 08 § 8) :
 *  (a) `PENDING` de plus de 3 min (vérifiés au plus tous les 3 min) et `PENDING` échus ;
 *  (c) `EXPIRED` de moins de 24 h (au plus toutes les 30 min) : crédit tardif possible ;
 *  (d) `INITIATING` de plus de 2 min : rejeu avec la MÊME clé d'idempotence ; au-delà de 10 min, ou si un OTP
 *      de pré-paiement (non conservé) était nécessaire : `FAILED initiation_timeout`.
 * Toute erreur d'un dépôt est journalisée et n'arrête pas les autres.
 */
export async function runDepositReconcile(env: Env): Promise<ReconcileReport | null> {
  const log = createLogger(env.LOG_LEVEL, { job: 'deposit-reconcile' });
  const sql = createSql(env);
  try {
    let client;
    try {
      client = saspayClientFor(env, log);
    } catch (err) {
      log.error('deposit.provider_config_invalid', { err });
      return null;
    }
    const deps: DepositDeps = { sql, env, log, client };

    const toSettle = await sql<{ id: string }[]>`
      SELECT id FROM deposits
       WHERE (status = 'PENDING' AND created_at < now() - interval '3 minutes'
              AND (last_verified_at IS NULL OR last_verified_at < now() - interval '3 minutes'))
          OR (status = 'PENDING' AND expires_at < now())
          OR (status = 'EXPIRED' AND expires_at > now() - interval '24 hours'
              AND (last_verified_at IS NULL OR last_verified_at < now() - interval '30 minutes'))
       ORDER BY created_at LIMIT ${BATCH}`;
    let changed = 0;
    for (const { id } of toSettle) {
      try {
        const result = await settleDeposit(deps, id, { force: true });
        if (result.changed) changed += 1;
      } catch (err) {
        log.error('deposit.reconcile_failed', { depositId: id, err });
      }
    }

    const stuck = await sql<
      (DepositRow & {
        age_minutes: number;
        first_name: string | null;
        last_name: string | null;
        country_iso2: string;
      })[]
    >`
      SELECT ${depositColumns(sql)},
             extract(epoch FROM now() - created_at) / 60 AS age_minutes,
             (SELECT first_name FROM users u WHERE u.id = deposits.user_id) AS first_name,
             (SELECT last_name FROM users u WHERE u.id = deposits.user_id) AS last_name,
             (SELECT country_iso2 FROM users u WHERE u.id = deposits.user_id) AS country_iso2
        FROM deposits
       WHERE status = 'INITIATING' AND created_at < now() - interval '2 minutes'
       ORDER BY created_at LIMIT ${BATCH}`;
    let replayed = 0;
    let failed = 0;
    for (const row of stuck) {
      try {
        if (row.age_minutes > 10 || needsPrepaymentOtp(row.network)) {
          if (await failDeposit(sql, row.id, 'INITIATING', 'initiation_timeout')) failed += 1;
          continue;
        }
        if (row.first_name === null || row.last_name === null) {
          await failDeposit(sql, row.id, 'INITIATING', 'initiation_failed');
          failed += 1;
          continue;
        }
        replayed += 1;
        await initiateWithProvider(
          deps,
          row,
          {
            userId: row.user_id,
            firstName: row.first_name,
            lastName: row.last_name,
            country: row.country_iso2,
          },
          { replayOnTransientError: false },
        );
      } catch (err) {
        log.error('deposit.reconcile_failed', { depositId: row.id, err });
      }
    }

    const report = {
      settled: toSettle.length,
      changed,
      initiatingReplayed: replayed,
      initiatingFailed: failed,
    };
    log.info('deposit.reconcile', report);
    return report;
  } catch (err) {
    log.error('deposit.reconcile_failed', { err });
    return null;
  } finally {
    await closeSql(sql);
  }
}
