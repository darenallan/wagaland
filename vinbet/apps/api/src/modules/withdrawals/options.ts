import { getCountry } from '@vinbet/shared/countries';
import { WITHDRAWAL_MAX_XOF, WITHDRAWAL_MIN_XOF } from '@vinbet/shared/limits';
import { maskE164 } from '@vinbet/shared/phone';
import type { WithdrawalNetworkOption, WithdrawalOptions } from '@vinbet/shared/schemas';
import type { Env } from '../../env.ts';
import type { Queryable } from '../../lib/db.ts';
import type { Logger } from '../../lib/logger.ts';
import type { SessionUser } from '../auth/session.ts';
import { currentSnapshot } from '../deposits/options.ts';
import { feeEstimateFor } from './fees.ts';
import { isPaused } from './model.ts';

/**
 * Réseaux proposés pour le retrait (doc 08 § 17) : référentiel ∩ `GET /networks/` actifs ∩ `my-rates`
 * (`payout.available`, sans OTP), mêmes caches que le dépôt. Si SasPay est injoignable, repli sur le référentiel
 * sans estimation des frais : un réseau indisponible sera refusé DÉFINITIVEMENT par SasPay (argent rendu).
 */
export async function getWithdrawalOptions(
  env: Env,
  sql: Queryable,
  log: Logger,
  user: SessionUser['user'],
  now: number = Date.now(),
): Promise<WithdrawalOptions> {
  const ref = getCountry(user.country);
  const snap = await currentSnapshot(env, log, now);
  const networks: WithdrawalNetworkOption[] = [];

  for (const net of ref.networks) {
    let min: number = WITHDRAWAL_MIN_XOF;
    let max: number = WITHDRAWAL_MAX_XOF;
    let feeEstimate: WithdrawalNetworkOption['feeEstimate'] = null;
    if (snap !== null) {
      const active = snap.networks.some((n) => n.code === net.code && n.isActive);
      const rate = snap.rates.find(
        (r) => r.countryCode === user.country && r.networkCode === net.code,
      );
      if (!active || !rate?.payoutAvailable) continue;
      if (rate.payoutTiers.length > 0) {
        min = Math.max(min, Math.min(...rate.payoutTiers.map((t) => t.minAmount)));
        const maxima = rate.payoutTiers.map((t) => t.maxAmount);
        if (!maxima.includes(null)) max = Math.min(max, Math.max(...(maxima as number[])));
      }
      feeEstimate = feeEstimateFor(rate.payoutTiers, Math.max(min, WITHDRAWAL_MIN_XOF));
    }
    if (min > max) continue;
    networks.push({ code: net.code, name: net.name, min, max, feeEstimate });
  }

  const rows = await sql<{ balance: number }[]>`
    SELECT balance FROM ledger_accounts WHERE user_id = ${user.id} AND kind = 'user_cash'`;
  return {
    country: user.country,
    currency: 'XOF',
    min: WITHDRAWAL_MIN_XOF,
    max: WITHDRAWAL_MAX_XOF,
    available: rows[0]?.balance ?? 0,
    beneficiaryMasked: maskE164(user.phone),
    paused: isPaused(env),
    networks,
  };
}
