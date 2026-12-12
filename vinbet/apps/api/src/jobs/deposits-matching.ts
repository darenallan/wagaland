import type { Env } from '../env.ts';
import { closeSql, createSql } from '../lib/db.ts';
import { createLogger } from '../lib/logger.ts';
import { saspayClientFor } from '../modules/deposits/client.ts';
import type { DepositDeps } from '../modules/deposits/initiate.ts';
import { settleDeposit } from '../modules/deposits/settle.ts';
import { writeAudit } from '../modules/audit/audit.ts';
import { runInvariantChecks } from '../modules/wallet/invariants.ts';

export interface MatchingReport {
  readonly providerSuccess: number;
  readonly settledLate: number;
  readonly orphans: number;
  readonly mismatches: number;
  readonly reviews: number;
  readonly creditedToday: number;
  readonly invariantViolations: number;
}

const WINDOW_HOURS = 48;

/**
 * Rapprochement quotidien (cron `0 3 * * *`, doc 08 § 8) avec `GET /transactions/` de SasPay (48 dernières heures) :
 *  1. SasPay `SUCCESS` et dépôt `PENDING`/`EXPIRED` → `settleDeposit` (crédit par la voie normale, après `/verify/`) ;
 *  2. SasPay `SUCCESS` sans dépôt chez nous (orphelin) → alerte, AUCUN crédit ;
 *  3. dépôt `CREDITED` sans transaction `SUCCESS` correspondante, ou montant différent → alerte `deposit.mismatch` ;
 *  4. dépôt `FAILED` mais SasPay `SUCCESS` → `REVIEW`, jamais de crédit automatique ;
 * puis les `EXPIRED` de 1 à 7 jours (hors fenêtre) et les invariants du grand livre.
 */
export async function runDepositMatching(env: Env): Promise<MatchingReport | null> {
  const log = createLogger(env.LOG_LEVEL, { job: 'deposit-matching' });
  const sql = createSql(env);
  try {
    const client = saspayClientFor(env, log);
    const deps: DepositDeps = { sql, env, log, client };
    const since = new Date(Date.now() - WINDOW_HOURS * 3600_000);
    const transactions = await client.listTransactions(since);
    const successes = transactions.filter(
      (t) => t.status === 'SUCCESS' && t.flowDirection === 'INBOUND',
    );
    const ids = successes.map((t) => t.id);

    const known =
      ids.length === 0
        ? []
        : await sql<{ id: string; status: string; amount: number; saspay_payment_id: string }[]>`
          SELECT id, status, amount, saspay_payment_id FROM deposits WHERE saspay_payment_id = ANY(${ids}::uuid[])`;
    const byPayment = new Map(known.map((d) => [d.saspay_payment_id, d]));

    let settledLate = 0;
    let orphans = 0;
    let mismatches = 0;
    let reviews = 0;
    for (const tx of successes) {
      const deposit = byPayment.get(tx.id);
      if (!deposit) {
        orphans += 1;
        log.error('deposit.orphan', { providerPaymentId: tx.id, amount: tx.requestedAmount });
        continue;
      }
      if (deposit.status === 'PENDING' || deposit.status === 'EXPIRED') {
        const result = await settleDeposit(deps, deposit.id, { force: true });
        if (result.changed) settledLate += 1;
      } else if (deposit.status === 'FAILED') {
        const moved = await sql.begin(async (q) => {
          const rows = await q`
            UPDATE deposits SET status = 'REVIEW', reason = 'late_success_after_failure'
             WHERE id = ${deposit.id} AND status = 'FAILED' RETURNING id`;
          if (rows.length === 0) return false;
          await writeAudit(q, {
            actorType: 'system',
            action: 'deposit.review',
            subjectType: 'deposit',
            subjectId: deposit.id,
            metadata: { reason: 'late_success_after_failure', amount: deposit.amount },
          });
          return true;
        });
        if (moved) {
          reviews += 1;
          log.error('deposit.review', {
            depositId: deposit.id,
            reason: 'late_success_after_failure',
          });
        }
      } else if (deposit.status === 'CREDITED' && tx.requestedAmount !== deposit.amount) {
        mismatches += 1;
        log.error('deposit.mismatch', { depositId: deposit.id, kind: 'amount' });
      }
    }

    // Dépôts crédités dans la fenêtre dont la transaction SasPay n'est pas `SUCCESS` dans la liste.
    const successSet = new Set(ids);
    const credited = await sql<{ id: string; saspay_payment_id: string; created_at: Date }[]>`
      SELECT id, saspay_payment_id, created_at FROM deposits
       WHERE status = 'CREDITED' AND created_at >= ${since} AND saspay_payment_id IS NOT NULL`;
    for (const d of credited) {
      if (!successSet.has(d.saspay_payment_id)) {
        mismatches += 1;
        log.error('deposit.mismatch', { depositId: d.id, kind: 'no_provider_success' });
      }
    }

    // EXPIRED de 1 à 7 jours : revérifiés une fois par jour (au-delà de 24 h, le cron `*/5` ne s'en occupe plus).
    const old = await sql<{ id: string }[]>`
      SELECT id FROM deposits
       WHERE status = 'EXPIRED' AND expires_at <= now() - interval '24 hours'
         AND expires_at > now() - interval '7 days' LIMIT 200`;
    for (const { id } of old) {
      const result = await settleDeposit(deps, id, { force: true });
      if (result.changed) settledLate += 1;
    }

    const [today] = await sql<{ total: number }[]>`
      SELECT coalesce(sum(amount), 0)::bigint AS total FROM deposits
       WHERE status = 'CREDITED' AND credited_at >= date_trunc('day', now())`;
    const violations = (await runInvariantChecks(sql)).reduce((n, r) => n + r.violations.length, 0);
    if (violations > 0) log.error('ledger.invariant_violated', { violations });

    const report: MatchingReport = {
      providerSuccess: successes.length,
      settledLate,
      orphans,
      mismatches,
      reviews,
      creditedToday: today?.total ?? 0,
      invariantViolations: violations,
    };
    log.info('reconciliation.report', { ...report });
    return report;
  } catch (err) {
    log.error('reconciliation.failed', { err });
    return null;
  } finally {
    await closeSql(sql);
  }
}
