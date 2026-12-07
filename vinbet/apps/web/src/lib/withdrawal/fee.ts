import type { WithdrawalFeeEstimate } from '@vinbet/shared/schemas';

/**
 * Estimation « environ » des frais d'un retrait (doc 11 § 2 quinquies, doc 08 § 17). Les frais sont à la
 * charge du joueur (`DEDUCTED`) : il reçoit `montant − frais`. Ce n'est jamais un tarif exact : le montant
 * réel est confirmé à `PAID`. Arrondi au franc supérieur (prudent pour le joueur), borné par le montant.
 */
export function estimateFee(amount: number, estimate: WithdrawalFeeEstimate | null): number | null {
  if (estimate === null || !Number.isSafeInteger(amount) || amount <= 0) return null;
  // Pourcentage en millièmes entiers : aucun flottant sur l'argent.
  const percentMilli = Math.round(estimate.percent * 1000);
  const proportional = Math.ceil((amount * percentMilli) / 100_000);
  let fee = Math.max(proportional, estimate.min);
  if (estimate.cap !== null) fee = Math.min(fee, estimate.cap);
  return Math.min(fee, amount);
}
