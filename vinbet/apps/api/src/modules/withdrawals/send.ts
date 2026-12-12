import { PAYOUT_ORDER_TTL_SECONDS, WITHDRAWAL_UNKNOWN_MAX_HOURS } from '@vinbet/shared/limits';
import type { Sql } from '../../lib/db.ts';
import { writeAudit } from '../audit/audit.ts';
import { releaseWithdrawal } from './finalize.ts';
import { withdrawalColumns, type WithdrawalDeps, type WithdrawalRow } from './model.ts';

export type SendResult =
  /** Plus rien à envoyer pour ce message (envoyé, libéré, ou pas dans un état d'envoi). */
  | 'done'
  /** Réponse incertaine : l'argent reste bloqué, le MÊME ordre sera rejoué. */
  | 'retry';

/** Refus d'exploitation de SasPay (doc 08 § 22) : alerte `payout.provider_blocked`, jamais de libération. */
const BLOCKING_CODES = new Set([
  'ip_not_whitelisted',
  'payout_not_enabled',
  'wallet_frozen',
  'no_route_available',
]);

/**
 * Envoie l'ordre d'un retrait au relais (doc 08 §§ 21-22). Ne libère l'argent que sur un rejet DÉFINITIF de
 * l'initialisation ; toute incertitude laisse le retrait en `SENDING` (ou `UNKNOWN`) et l'ordre se rejoue avec le même
 * `orderId` : la clé d'idempotence de SasPay et le journal du relais empêchent un second payout. Jamais d'appel réseau
 * dans une transaction.
 */
export async function sendWithdrawal(
  deps: WithdrawalDeps,
  withdrawalId: string,
): Promise<SendResult> {
  const { sql, log, relay } = deps;

  // 1. Prise de l'ordre : APPROVED / UNKNOWN → SENDING (un SENDING resté en plan est simplement repris).
  const claimed = await sql.begin(async (tx): Promise<WithdrawalRow | null> => {
    const rows = await tx<WithdrawalRow[]>`
      SELECT ${withdrawalColumns(tx)} FROM withdrawals WHERE id = ${withdrawalId} FOR UPDATE`;
    const row = rows[0];
    if (row?.saspay_payout_id !== null) return null;
    if (row.status !== 'APPROVED' && row.status !== 'SENDING' && row.status !== 'UNKNOWN')
      return null;
    const updated = await tx<WithdrawalRow[]>`
      UPDATE withdrawals
         SET status = 'SENDING', attempts = attempts + 1, last_attempt_at = now()
       WHERE id = ${withdrawalId}
      RETURNING ${withdrawalColumns(tx)}`;
    return updated[0] ?? null;
  });
  if (!claimed) return 'done';

  // 2. L'ordre est signé à CHAQUE tentative (validité 120 s) ; le numéro vient de la base, jamais du client.
  const issuedAt = Math.floor(Date.now() / 1000);
  const outcome = await relay.sendPayout({
    orderId: claimed.id,
    country: claimed.country,
    network: claimed.network,
    msisdn: claimed.beneficiary_phone,
    amount: claimed.amount,
    currency: 'XOF',
    issuedAt,
    expiresAt: issuedAt + PAYOUT_ORDER_TTL_SECONDS,
  });

  // 3. Conclusion.
  switch (outcome.outcome) {
    case 'accepted': {
      await sql.begin(async (tx) => {
        const rows = await tx<WithdrawalRow[]>`
          SELECT ${withdrawalColumns(tx)} FROM withdrawals WHERE id = ${withdrawalId} FOR UPDATE`;
        const row = rows[0];
        if (!row || (row.status !== 'SENDING' && row.status !== 'UNKNOWN')) return;
        await tx`
          UPDATE withdrawals SET status = 'PENDING', saspay_payout_id = ${outcome.payoutId}
           WHERE id = ${withdrawalId}`;
        await writeAudit(tx, {
          actorType: 'system',
          action: 'withdrawal.sent',
          subjectType: 'withdrawal',
          subjectId: withdrawalId,
          metadata: { amount: row.amount, network: row.network, attempts: row.attempts },
        });
      });
      return 'done';
    }
    case 'rejected': {
      await sql.begin(async (tx) => {
        const rows = await tx<WithdrawalRow[]>`
          SELECT ${withdrawalColumns(tx)} FROM withdrawals WHERE id = ${withdrawalId} FOR UPDATE`;
        const row = rows[0];
        if (!row || (row.status !== 'SENDING' && row.status !== 'UNKNOWN')) return;
        await releaseWithdrawal(tx, row, 'FAILED', 'provider_rejected', {
          action: 'withdrawal.failed',
          actorType: 'system',
          metadata: { code: outcome.code },
        });
      });
      log.warn('withdrawal.rejected', { withdrawalId, code: outcome.code });
      return 'done';
    }
    case 'unknown': {
      if (BLOCKING_CODES.has(outcome.code)) {
        log.error('payout.provider_blocked', { withdrawalId, code: outcome.code });
      } else if (outcome.relayRefused) {
        log.error('payout.relay_refused', { withdrawalId, code: outcome.code });
      } else {
        log.warn('withdrawal.send_uncertain', { withdrawalId, code: outcome.code });
      }
      return 'retry';
    }
  }
}

/** File épuisée : l'envoi reste incertain (`SENDING` → `UNKNOWN`), l'argent aussi reste bloqué ; le cron reprend. */
export async function markWithdrawalUnknown(sql: Sql, withdrawalId: string): Promise<boolean> {
  return sql.begin(async (tx) => {
    const rows = await tx<{ status: string; amount: number }[]>`
      SELECT status, amount FROM withdrawals WHERE id = ${withdrawalId} FOR UPDATE`;
    const row = rows[0];
    if (row?.status !== 'SENDING') return false;
    await tx`UPDATE withdrawals SET status = 'UNKNOWN' WHERE id = ${withdrawalId}`;
    await writeAudit(tx, {
      actorType: 'system',
      action: 'withdrawal.unknown',
      subjectType: 'withdrawal',
      subjectId: withdrawalId,
      metadata: { amount: row.amount },
    });
    return true;
  });
}

/**
 * `SENDING` / `UNKNOWN` sans identifiant de payout depuis plus de 24 h : `REVIEW` (la durée de rétention de
 * l'idempotence de SasPay n'est pas documentée, on ne s'y fie pas plus longtemps). Argent TOUJOURS bloqué,
 * aucune écriture automatique : l'issue se tranche à la main.
 */
export async function reviewStuckWithdrawals(sql: Sql): Promise<string[]> {
  const stuck = await sql<{ id: string; amount: number }[]>`
    SELECT id, amount FROM withdrawals
     WHERE status IN ('SENDING', 'UNKNOWN') AND saspay_payout_id IS NULL
       AND approved_at < now() - make_interval(hours => ${WITHDRAWAL_UNKNOWN_MAX_HOURS})
     ORDER BY approved_at LIMIT 50`;
  const moved: string[] = [];
  for (const { id, amount } of stuck) {
    const done = await sql.begin(async (tx) => {
      const rows = await tx<{ status: string }[]>`
        SELECT status FROM withdrawals WHERE id = ${id} FOR UPDATE`;
      const status = rows[0]?.status;
      if (status !== 'SENDING' && status !== 'UNKNOWN') return false;
      await tx`UPDATE withdrawals SET status = 'REVIEW', reason = 'stuck_unknown' WHERE id = ${id}`;
      await writeAudit(tx, {
        actorType: 'system',
        action: 'withdrawal.review',
        subjectType: 'withdrawal',
        subjectId: id,
        metadata: { reason: 'stuck_unknown', amount },
      });
      return true;
    });
    if (done) moved.push(id);
  }
  return moved;
}
