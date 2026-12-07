import { maskE164 } from '@vinbet/shared/phone';
import { withdrawalPhase, type Withdrawal, type WithdrawalStatus } from '@vinbet/shared/schemas';
import type { Env } from '../../env.ts';
import type { Queryable, Sql } from '../../lib/db.ts';
import type { Logger } from '../../lib/logger.ts';
import type { PayoutRelayClient } from '../../providers/payout-relay/index.ts';

/** Ligne de `withdrawals` (colonnes lues par l'application ; `request_hash` et `client_key` restent en base). */
export interface WithdrawalRow {
  id: string;
  user_id: string;
  beneficiary_phone: string;
  country: string;
  network: string;
  amount: number;
  status: WithdrawalStatus;
  approval: 'auto' | 'manual' | null;
  approved_by: string | null;
  approved_at: Date | null;
  reason: string | null;
  anomaly: string | null;
  attempts: number;
  last_attempt_at: Date | null;
  enqueued_at: Date | null;
  saspay_payout_id: string | null;
  net_amount: number | null;
  fee_amount: number | null;
  last_verified_at: Date | null;
  finalized_at: Date | null;
  created_at: Date;
}

export function withdrawalColumns(sql: Queryable) {
  return sql`id, user_id, beneficiary_phone, country, network, amount, status, approval, approved_by,
    approved_at, reason, anomaly, attempts, last_attempt_at, enqueued_at, saspay_payout_id, net_amount,
    fee_amount, last_verified_at, finalized_at, created_at`;
}

export async function loadWithdrawal(sql: Queryable, id: string): Promise<WithdrawalRow | null> {
  const rows = await sql<
    WithdrawalRow[]
  >`SELECT ${withdrawalColumns(sql)} FROM withdrawals WHERE id = ${id}`;
  return rows[0] ?? null;
}

/** Ce que les opérations sur un retrait utilisent (le client du relais n'est requis que pour envoyer ou vérifier). */
export interface WithdrawalDeps {
  readonly sql: Sql;
  readonly env: Env;
  readonly log: Logger;
  readonly relay: PayoutRelayClient;
}

/** États « ouverts » : ni `PAID`, ni `FAILED`, ni `REJECTED`, ni `CANCELLED` (doc 08 § 16). */
export const OPEN_STATUSES = [
  'HELD',
  'APPROVED',
  'SENDING',
  'PENDING',
  'UNKNOWN',
  'REVIEW',
] as const satisfies readonly WithdrawalStatus[];

/**
 * Représentation publique : aucun identifiant SasPay, aucun motif, aucun détail du relais, aucun numéro
 * en clair (doc 05 § 3 quinquies). Les frais et le net ne sont connus qu'à `PAID`.
 */
export function toWithdrawalView(row: WithdrawalRow): Withdrawal {
  const paid = row.status === 'PAID';
  return {
    id: row.id,
    network: row.network,
    amount: row.amount,
    beneficiaryMasked: maskE164(row.beneficiary_phone),
    status: row.status,
    phase: withdrawalPhase(row.status),
    canCancel: row.status === 'HELD',
    net: paid ? row.net_amount : null,
    fee: paid ? row.fee_amount : null,
    createdAt: row.created_at.toISOString(),
    paidAt: paid && row.finalized_at ? row.finalized_at.toISOString() : null,
  };
}

/** Variable booléenne de `wrangler.jsonc` (`"true"` seulement). */
export function isPaused(env: Pick<Env, 'WITHDRAWALS_PAUSED'>): boolean {
  return env.WITHDRAWALS_PAUSED === 'true';
}

/** Entier XOF positif d'une variable du Worker, ou la valeur par défaut si absente ou illisible. */
export function envXof(raw: string | undefined, fallback: number): number {
  if (raw === undefined || !/^[0-9]{1,12}$/.test(raw)) return fallback;
  return Number(raw);
}
