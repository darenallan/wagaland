import {
  DEPOSIT_EXPIRED_RECHECK_DAYS,
  DEPOSIT_VERIFY_MIN_INTERVAL_SECONDS,
} from '@vinbet/shared/limits';
import { depositEntry } from '../wallet/operations.ts';
import { getSystemAccounts, getUserAccounts } from '../wallet/accounts.ts';
import { postEntry } from '../wallet/post-entry.ts';
import { writeAudit } from '../audit/audit.ts';
import { ProviderError, type VerifiedPayment } from '../../providers/saspay/index.ts';
import { depositColumns, loadDeposit, type DepositRow } from './model.ts';
import type { DepositDeps } from './initiate.ts';

export type ReviewReason =
  | 'amount_mismatch'
  | 'net_mismatch'
  | 'currency_mismatch'
  | 'direction_mismatch'
  | 'decimal_amount'
  | 'late_success_after_failure';

export interface SettleResult {
  readonly status: DepositRow['status'] | 'NOT_FOUND';
  /** `true` : l'état du dépôt a changé pendant cet appel. */
  readonly changed: boolean;
  /** `true` : SasPay n'a pas pu répondre (réessai conseillé : file, cron). */
  readonly providerError: boolean;
}

const SETTLEABLE = new Set<DepositRow['status']>(['PENDING', 'EXPIRED']);

/**
 * Contrôles de cohérence AVANT tout crédit (doc 08 § 7). Renvoie le motif de `REVIEW`, ou `null` si tout concorde.
 * Le crédit est toujours `deposits.amount` ; SasPay doit avoir encaissé exactement ce montant, net de frais.
 */
export function reviewReasonFor(
  row: Pick<DepositRow, 'amount'>,
  v: VerifiedPayment,
): ReviewReason | null {
  if (v.flowDirection !== 'INBOUND') return 'direction_mismatch';
  if (v.currency !== 'XOF') return 'currency_mismatch';
  if (v.requestedAmount === null || v.netAmount === null || v.debitedAmount === null)
    return 'decimal_amount';
  if (v.requestedAmount !== row.amount) return 'amount_mismatch';
  if (v.netAmount !== row.amount || v.debitedAmount < v.netAmount) return 'net_mismatch';
  return null;
}

/**
 * LE SEUL endroit où un dépôt change d'état après sa création (doc 08 § 7). Idempotent, sûr en concurrence :
 * appel réseau hors transaction, puis verrou de ligne, relecture de l'état et écriture dans la MÊME transaction
 * que l'écriture du grand livre. Le statut ou les montants d'un webhook n'entrent jamais ici : seul `/verify/` fait foi.
 */
export async function settleDeposit(
  deps: DepositDeps,
  depositId: string,
  options: { force?: boolean } = {},
): Promise<SettleResult> {
  const { sql, log, client } = deps;
  const row = await loadDeposit(sql, depositId);
  if (!row) return { status: 'NOT_FOUND', changed: false, providerError: false };
  const unchanged = (providerError = false): SettleResult => ({
    status: row.status,
    changed: false,
    providerError,
  });
  if (!SETTLEABLE.has(row.status)) return unchanged();

  if (
    options.force !== true &&
    row.last_verified_at !== null &&
    Date.now() - row.last_verified_at.getTime() < DEPOSIT_VERIFY_MIN_INTERVAL_SECONDS * 1000
  ) {
    return unchanged();
  }

  let paymentId = row.saspay_payment_id;
  try {
    // Dépôt « checkout » : la session ne donne l'identifiant du paiement qu'une fois payée (doc 08 § 9).
    if (paymentId === null) {
      if (row.method !== 'checkout' || row.provider_session_id === null) return unchanged();
      const session = await client.checkoutStatus(row.provider_session_id);
      if (session.transactionId === null) {
        await touchOrExpire(deps, row);
        return { ...(await currentResult(deps, row)), providerError: false };
      }
      await sql`
        UPDATE deposits SET saspay_payment_id = ${session.transactionId}
         WHERE id = ${row.id} AND saspay_payment_id IS NULL AND status IN ('PENDING', 'EXPIRED')`;
      paymentId = session.transactionId;
    }

    const verified = await client.verifyPayment(paymentId);
    if (verified.id !== paymentId) {
      log.error('saspay.id_mismatch', { depositId: row.id });
      return unchanged(true);
    }
    return await apply(deps, row.id, verified);
  } catch (err) {
    if (err instanceof ProviderError) {
      if (err.kind === 'rejected' && err.httpStatus === 404) {
        log.error('saspay.payment_not_found', { depositId: row.id });
      } else {
        log.warn('deposit.settle_provider_error', { depositId: row.id, kind: err.kind });
      }
      return unchanged(err.kind !== 'rejected');
    }
    throw err;
  }
}

async function currentResult(
  deps: DepositDeps,
  before: DepositRow,
): Promise<Omit<SettleResult, 'providerError'>> {
  const now = await loadDeposit(deps.sql, before.id);
  return {
    status: now?.status ?? before.status,
    changed: (now?.status ?? before.status) !== before.status,
  };
}

/** Pas de transaction connue : on note le contrôle, et on expire si le délai est passé. */
async function touchOrExpire(deps: DepositDeps, row: DepositRow): Promise<void> {
  await deps.sql.begin(async (tx) => {
    const rows = await tx<{ status: string; is_expired: boolean }[]>`
      SELECT status, (expires_at IS NOT NULL AND expires_at < now()) AS is_expired
        FROM deposits WHERE id = ${row.id} FOR UPDATE`;
    const current = rows[0];
    if (current?.status !== 'PENDING') return;
    if (current.is_expired) {
      await tx`UPDATE deposits SET status = 'EXPIRED', last_verified_at = now() WHERE id = ${row.id}`;
      await writeAudit(tx, {
        actorType: 'system',
        action: 'deposit.expired',
        subjectType: 'deposit',
        subjectId: row.id,
        metadata: { network: row.network, amount: row.amount },
      });
    } else {
      await tx`UPDATE deposits SET last_verified_at = now() WHERE id = ${row.id}`;
    }
  });
}

async function apply(
  deps: DepositDeps,
  depositId: string,
  v: VerifiedPayment,
): Promise<SettleResult> {
  const { sql, log } = deps;
  return sql.begin(async (tx): Promise<SettleResult> => {
    // Verrou de ligne puis RELECTURE : un autre acteur (webhook, cron, rafraîchissement) a pu conclure entre-temps.
    const rows = await tx<(DepositRow & { is_expired: boolean; expired_days: number })[]>`
      SELECT ${depositColumns(tx)},
             (expires_at IS NOT NULL AND expires_at < now()) AS is_expired,
             coalesce(extract(epoch FROM now() - expires_at) / 86400, 0)::float8 AS expired_days
        FROM deposits WHERE id = ${depositId} FOR UPDATE`;
    const row = rows[0];
    if (!row) return { status: 'NOT_FOUND', changed: false, providerError: false };
    const same = (): SettleResult => ({ status: row.status, changed: false, providerError: false });
    const moved = (status: DepositRow['status']): SettleResult => ({
      status,
      changed: true,
      providerError: false,
    });

    if (!SETTLEABLE.has(row.status)) return same();
    if (row.status === 'EXPIRED' && row.expired_days > DEPOSIT_EXPIRED_RECHECK_DAYS) return same();

    switch (v.status) {
      case 'SUCCESS': {
        const reason = reviewReasonFor(row, v);
        if (reason !== null) {
          await tx`UPDATE deposits SET status = 'REVIEW', reason = ${reason}, last_verified_at = now() WHERE id = ${row.id}`;
          await writeAudit(tx, {
            actorType: 'system',
            action: 'deposit.review',
            subjectType: 'deposit',
            subjectId: row.id,
            metadata: { reason, network: row.network, amount: row.amount },
          });
          log.error('deposit.review', { depositId: row.id, reason });
          return moved('REVIEW');
        }
        const ctx = {
          user: await getUserAccounts(tx, row.user_id),
          system: await getSystemAccounts(tx),
        };
        // Idempotent : une écriture déjà postée (rejeu) est rattachée sans doubler le crédit.
        const posted = await postEntry(tx, depositEntry(ctx, row.id, row.amount));
        const debited = v.debitedAmount ?? row.amount;
        await tx`
          UPDATE deposits
             SET status = 'CREDITED', credited_at = now(), last_verified_at = now(),
                 ledger_entry_id = ${posted.entryId}, debited_amount = ${debited},
                 fee_amount = ${debited - row.amount}
           WHERE id = ${row.id}`;
        await writeAudit(tx, {
          actorType: 'system',
          action: 'deposit.credited',
          subjectType: 'deposit',
          subjectId: row.id,
          metadata: { network: row.network, amount: row.amount, fee: debited - row.amount },
        });
        return moved('CREDITED');
      }
      case 'FAILED':
      case 'CANCELLED': {
        if (row.status !== 'PENDING') {
          await tx`UPDATE deposits SET last_verified_at = now() WHERE id = ${row.id}`;
          return same();
        }
        const reason = v.status === 'FAILED' ? 'provider_failed' : 'provider_cancelled';
        await tx`UPDATE deposits SET status = 'FAILED', reason = ${reason}, last_verified_at = now() WHERE id = ${row.id}`;
        await writeAudit(tx, {
          actorType: 'system',
          action: 'deposit.failed',
          subjectType: 'deposit',
          subjectId: row.id,
          metadata: { reason, network: row.network, amount: row.amount },
        });
        return moved('FAILED');
      }
      default: {
        // PENDING, ou statut inconnu : jamais un crédit.
        if (v.status === 'UNKNOWN') log.error('saspay.unknown_status', { depositId: row.id });
        if (row.status === 'PENDING' && row.is_expired) {
          await tx`UPDATE deposits SET status = 'EXPIRED', last_verified_at = now() WHERE id = ${row.id}`;
          await writeAudit(tx, {
            actorType: 'system',
            action: 'deposit.expired',
            subjectType: 'deposit',
            subjectId: row.id,
            metadata: { network: row.network, amount: row.amount },
          });
          return moved('EXPIRED');
        }
        await tx`UPDATE deposits SET last_verified_at = now() WHERE id = ${row.id}`;
        return same();
      }
    }
  });
}
