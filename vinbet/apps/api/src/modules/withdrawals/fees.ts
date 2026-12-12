import type { WithdrawalFeeEstimate } from '@vinbet/shared/schemas';
import type { PayoutFeeTier } from '../../providers/saspay/index.ts';

/**
 * Estimation des frais affichée « environ » (doc 08 § 17) à partir des paliers de payout de `my-rates` :
 * pourcentage, minimum (plancher ou frais fixe) et plafond du palier qui couvre `reference`. Jamais un tarif exact :
 * les frais réels (`montant − net_amount`) ne sont connus qu'à `PAID`.
 */
export function feeEstimateFor(
  tiers: readonly PayoutFeeTier[],
  reference: number,
): WithdrawalFeeEstimate | null {
  const tier =
    tiers.find(
      (t) => reference >= t.minAmount && (t.maxAmount === null || reference <= t.maxAmount),
    ) ?? tiers[0];
  if (tier === undefined) return null;
  return {
    percent: Math.min(100, tier.percentMilli / 1000),
    min: Math.max(tier.floor ?? 0, tier.fixed),
    cap: tier.cap,
  };
}
