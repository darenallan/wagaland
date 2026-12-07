import type { Tx } from '../../lib/db.ts';
import { writeAudit } from '../audit/audit.ts';
import { getSystemAccounts, getUserAccounts } from '../wallet/accounts.ts';
import { withdrawalReleaseEntry, withdrawalSettleEntry } from '../wallet/operations.ts';
import { postEntry } from '../wallet/post-entry.ts';

interface Finalizable {
  readonly id: string;
  readonly user_id: string;
  readonly amount: number;
}

export type ReleaseTarget = 'FAILED' | 'REJECTED' | 'CANCELLED';
export type ReleaseReason =
  'provider_rejected' | 'provider_failed' | 'manual_rejected' | 'cancelled_by_player';

/**
 * Rend l'argent bloqué au joueur (`withdrawal_release`) et ferme le retrait, dans la transaction de l'appelant
 * (qui détient le verrou de la ligne et a relu son état). Idempotent côté grand livre (clé `withdrawal:<id>:release`).
 * Un seul blocage, au plus un règlement OU une libération (invariant I6a, doc 07).
 */
export async function releaseWithdrawal(
  tx: Tx,
  row: Finalizable,
  to: ReleaseTarget,
  reason: ReleaseReason,
  audit: {
    readonly action: string;
    readonly actorType: 'user' | 'system' | 'admin';
    readonly actorId?: string;
    readonly requestId?: string;
    readonly metadata?: Record<string, string | number | boolean | null>;
  },
): Promise<void> {
  const ctx = { user: await getUserAccounts(tx, row.user_id), system: await getSystemAccounts(tx) };
  const posted = await postEntry(tx, withdrawalReleaseEntry(ctx, row.id, row.amount));
  await tx`
    UPDATE withdrawals
       SET status = ${to}, reason = ${reason}, final_entry_id = ${posted.entryId}, finalized_at = now()
     WHERE id = ${row.id}`;
  await writeAudit(tx, {
    actorType: audit.actorType,
    ...(audit.actorId === undefined ? {} : { actorId: audit.actorId }),
    action: audit.action,
    subjectType: 'withdrawal',
    subjectId: row.id,
    ...(audit.requestId === undefined ? {} : { requestId: audit.requestId }),
    metadata: { amount: row.amount, reason, ...audit.metadata },
  });
}

/** Règle un retrait payé (`withdrawal_settle`) : le réservé sort vers SasPay ; `net`/`fee` viennent de `/verify/`. */
export async function settleHeld(
  tx: Tx,
  row: Finalizable,
  paid: { readonly net: number; readonly fee: number; readonly anomaly: string | null },
): Promise<void> {
  const ctx = { user: await getUserAccounts(tx, row.user_id), system: await getSystemAccounts(tx) };
  const posted = await postEntry(tx, withdrawalSettleEntry(ctx, row.id, row.amount));
  await tx`
    UPDATE withdrawals
       SET status = 'PAID', final_entry_id = ${posted.entryId}, net_amount = ${paid.net},
           fee_amount = ${paid.fee}, anomaly = ${paid.anomaly}, finalized_at = now(), last_verified_at = now()
     WHERE id = ${row.id}`;
  await writeAudit(tx, {
    actorType: 'system',
    action: 'withdrawal.paid',
    subjectType: 'withdrawal',
    subjectId: row.id,
    metadata: { amount: row.amount, net: paid.net, fee: paid.fee, anomaly: paid.anomaly },
  });
}
