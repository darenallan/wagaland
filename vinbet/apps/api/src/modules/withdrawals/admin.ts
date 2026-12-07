import type { Sql } from '../../lib/db.ts';
import { AppError } from '../../lib/errors.ts';
import { writeAudit } from '../audit/audit.ts';
import { releaseWithdrawal } from './finalize.ts';
import { withdrawalColumns, type WithdrawalRow } from './model.ts';

/** L'état du retrait ne permet pas l'opération demandée (script d'approbation). */
export class WithdrawalStateError extends Error {
  readonly status: string;
  constructor(status: string) {
    super(`état du retrait : ${status}`);
    this.name = 'WithdrawalStateError';
    this.status = status;
  }
}

const BY_PATTERN = /^[A-Za-z0-9._-]{2,40}$/;
// 1 à 100 caractères, sans caractère de contrôle (vérifié à la main : une classe regex le ferait refuser par ESLint).
function validReason(text: string): boolean {
  if (text.length < 1 || text.length > 100) return false;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return false;
  }
  return true;
}

async function lockRow(
  tx: Parameters<Parameters<Sql['begin']>[1]>[0],
  id: string,
): Promise<WithdrawalRow | null> {
  const rows = await tx<WithdrawalRow[]>`
    SELECT ${withdrawalColumns(tx)} FROM withdrawals WHERE id = ${id} FOR UPDATE`;
  return rows[0] ?? null;
}

/**
 * Approbation manuelle `HELD → APPROVED` (doc 08 § 20, W-7). N'écrit que l'état et l'audit (avec le NOM de
 * l'approbateur) ; l'envoi est repris par le cron `*\/5` (outbox) ou par la mise en file de l'appelant.
 */
export async function approveWithdrawal(sql: Sql, id: string, by: string): Promise<WithdrawalRow> {
  if (!BY_PATTERN.test(by)) throw new Error("nom d'approbateur invalide");
  return sql.begin(async (tx) => {
    const row = await lockRow(tx, id);
    if (!row) throw new WithdrawalStateError('NOT_FOUND');
    if (row.status !== 'HELD') throw new WithdrawalStateError(row.status);
    const updated = await tx<WithdrawalRow[]>`
      UPDATE withdrawals
         SET status = 'APPROVED', approval = 'manual', approved_by = ${by}, approved_at = now()
       WHERE id = ${id}
      RETURNING ${withdrawalColumns(tx)}`;
    await writeAudit(tx, {
      actorType: 'admin',
      action: 'withdrawal.approved',
      subjectType: 'withdrawal',
      subjectId: id,
      metadata: { approval: 'manual', by, amount: row.amount },
    });
    return updated[0] ?? row;
  });
}

/** Refus manuel `HELD → REJECTED` : l'argent est rendu (`withdrawal_release`). */
export async function rejectWithdrawal(
  sql: Sql,
  id: string,
  by: string,
  reasonText: string,
): Promise<void> {
  if (!BY_PATTERN.test(by)) throw new Error("nom d'approbateur invalide");
  if (!validReason(reasonText)) throw new Error('motif invalide (1 à 100 caractères)');
  await sql.begin(async (tx) => {
    const row = await lockRow(tx, id);
    if (!row) throw new WithdrawalStateError('NOT_FOUND');
    if (row.status !== 'HELD') throw new WithdrawalStateError(row.status);
    await releaseWithdrawal(tx, row, 'REJECTED', 'manual_rejected', {
      action: 'withdrawal.rejected',
      actorType: 'admin',
      metadata: { by, note: reasonText },
    });
  });
}

/**
 * Annulation par le joueur (W-8) : seulement `HELD`. Rejeu sur un retrait déjà annulé : renvoie la ligne (idempotent).
 * L'appartenance du retrait au joueur est vérifiée ICI, sous verrou.
 */
export async function cancelWithdrawal(
  sql: Sql,
  userId: string,
  id: string,
  requestId: string,
): Promise<void> {
  await sql.begin(async (tx) => {
    const row = await lockRow(tx, id);
    if (row?.user_id !== userId) throw new AppError('withdrawal_not_found');
    if (row.status === 'CANCELLED') return;
    if (row.status !== 'HELD') throw new AppError('withdrawal_not_cancellable');
    await releaseWithdrawal(tx, row, 'CANCELLED', 'cancelled_by_player', {
      action: 'withdrawal.cancelled',
      actorType: 'user',
      actorId: userId,
      requestId,
    });
  });
}
