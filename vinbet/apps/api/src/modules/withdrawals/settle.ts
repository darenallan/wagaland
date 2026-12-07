import { DEPOSIT_VERIFY_MIN_INTERVAL_SECONDS } from '@vinbet/shared/limits';
import type { VerifyOutcome } from '../../providers/payout-relay/index.ts';
import { releaseWithdrawal, settleHeld } from './finalize.ts';
import {
  loadWithdrawal,
  withdrawalColumns,
  type WithdrawalDeps,
  type WithdrawalRow,
} from './model.ts';

export interface SettleWithdrawalResult {
  readonly status: WithdrawalRow['status'] | 'NOT_FOUND';
  /** `true` : l'état du retrait a changé pendant cet appel. */
  readonly changed: boolean;
  /** `true` : le relais n'a pas pu répondre avec certitude (réessai conseillé : file, cron). */
  readonly providerError: boolean;
}

type Verified = Extract<VerifyOutcome, { outcome: 'verified' }>;
type Anomaly = 'net_mismatch' | 'currency_mismatch' | 'direction_mismatch' | 'decimal_amount';

/**
 * Cohérence d'un `SUCCESS` (doc 08 § 18). Contrairement au dépôt, un écart ne bloque PAS : l'argent est déjà parti,
 * le retrait passe `PAID` avec une anomalie (sinon le blocage resterait éternel). Renvoie le motif ou `null`.
 */
export function anomalyFor(row: Pick<WithdrawalRow, 'amount'>, v: Verified): Anomaly | null {
  if (v.flowDirection !== 'OUTBOUND') return 'direction_mismatch';
  if (v.currency !== 'XOF') return 'currency_mismatch';
  if (v.requestedAmount === null || v.netAmount === null) return 'decimal_amount';
  if (v.requestedAmount !== row.amount || v.netAmount > row.amount) return 'net_mismatch';
  return null;
}

/**
 * LE SEUL endroit où un retrait envoyé est réglé ou libéré (doc 08 § 22) : webhook, file et crons y passent tous, après
 * `/verify/` demandé au RELAIS (la clé du Worker n'a pas le scope PAYOUT). Idempotent, sûr en concurrence : appel réseau
 * hors transaction, puis verrou de ligne, relecture de l'état et écriture dans la MÊME transaction que le grand livre.
 * Le statut ou les montants d'un webhook n'entrent jamais ici.
 */
export async function settleWithdrawal(
  deps: WithdrawalDeps,
  withdrawalId: string,
  options: { force?: boolean } = {},
): Promise<SettleWithdrawalResult> {
  const { sql, log, relay } = deps;
  const row = await loadWithdrawal(sql, withdrawalId);
  if (!row) return { status: 'NOT_FOUND', changed: false, providerError: false };
  const unchanged = (providerError = false): SettleWithdrawalResult => ({
    status: row.status,
    changed: false,
    providerError,
  });
  // Sans identifiant de payout, rien à vérifier : c'est l'envoi (même ordre rejoué) qui le rattrape.
  if (row.status !== 'PENDING' || row.saspay_payout_id === null) return unchanged();
  if (
    options.force !== true &&
    row.last_verified_at !== null &&
    Date.now() - row.last_verified_at.getTime() < DEPOSIT_VERIFY_MIN_INTERVAL_SECONDS * 1000
  ) {
    return unchanged();
  }

  const verified = await relay.verifyPayout(row.saspay_payout_id);
  if (verified.outcome === 'unknown') {
    log.warn('withdrawal.verify_unknown', { withdrawalId: row.id, code: verified.code });
    return unchanged(true);
  }
  return apply(deps, row.id, verified);
}

async function apply(
  deps: WithdrawalDeps,
  withdrawalId: string,
  v: Verified,
): Promise<SettleWithdrawalResult> {
  const { sql, log } = deps;
  return sql.begin(async (tx): Promise<SettleWithdrawalResult> => {
    // Verrou de ligne puis RELECTURE : un autre acteur a pu conclure entre-temps.
    const rows = await tx<WithdrawalRow[]>`
      SELECT ${withdrawalColumns(tx)} FROM withdrawals WHERE id = ${withdrawalId} FOR UPDATE`;
    const row = rows[0];
    if (!row) return { status: 'NOT_FOUND', changed: false, providerError: false };
    const same = (): SettleWithdrawalResult => ({
      status: row.status,
      changed: false,
      providerError: false,
    });
    if (row.status !== 'PENDING') return same();

    switch (v.status) {
      case 'SUCCESS': {
        const anomaly = anomalyFor(row, v);
        // Montant net fiable seulement sans anomalie ; sinon on n'invente pas de frais (net = montant, frais = 0).
        const net = anomaly === null && v.netAmount !== null ? v.netAmount : row.amount;
        await settleHeld(tx, row, { net, fee: row.amount - net, anomaly });
        if (anomaly !== null) {
          log.error('withdrawal.anomaly', { withdrawalId: row.id, anomaly });
        }
        return { status: 'PAID', changed: true, providerError: false };
      }
      case 'FAILED': {
        await releaseWithdrawal(tx, row, 'FAILED', 'provider_failed', {
          action: 'withdrawal.failed',
          actorType: 'system',
        });
        return { status: 'FAILED', changed: true, providerError: false };
      }
      default: {
        // PENDING, ou statut inconnu : jamais un règlement ni une libération.
        if (v.status === 'UNKNOWN') log.error('payout.unknown_status', { withdrawalId: row.id });
        await tx`UPDATE withdrawals SET last_verified_at = now() WHERE id = ${row.id}`;
        return same();
      }
    }
  });
}
