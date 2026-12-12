import { getCountry, type CountryCode } from '@vinbet/shared/countries';
import { DEPOSIT_MAX_XOF, DEPOSIT_MIN_XOF } from '@vinbet/shared/limits';
import type { DepositNetworkOption, DepositOptions } from '@vinbet/shared/schemas';
import type { Env } from '../../env.ts';
import type { Logger } from '../../lib/logger.ts';
import type { ProviderNetwork, ProviderRate, SaspayClient } from '../../providers/saspay/index.ts';
import { saspayClientFor } from './client.ts';

/**
 * Réseaux proposés pour le dépôt (doc 08 § 3) : référentiel ∩ `GET /networks/` actifs ∩ `GET /pricing/my-rates/`
 * (dépôt disponible). Réponses de SasPay mises en mémoire 1 h PAR ISOLAT, une seule requête en vol ;
 * si SasPay est injoignable : dernière réponse connue (≤ 24 h), sinon référentiel statique (`degraded`).
 */

const FRESH_MS = 60 * 60 * 1000;
const STALE_MS = 24 * 60 * 60 * 1000;

export interface Snapshot {
  readonly at: number;
  readonly networks: readonly ProviderNetwork[];
  readonly rates: readonly ProviderRate[];
}

let snapshot: Snapshot | null = null;
let inflight: Promise<Snapshot | null> | null = null;

/** Tests : repart d'une mémoire vide. */
export function resetDepositOptionsCache(): void {
  snapshot = null;
  inflight = null;
}

async function refresh(client: SaspayClient, log: Logger): Promise<Snapshot | null> {
  try {
    const [networks, rates] = await Promise.all([client.listNetworks(), client.getMyRates()]);
    snapshot = { at: Date.now(), networks, rates };
    return snapshot;
  } catch (err) {
    log.warn('deposit.options_provider_failed', { err });
    return null;
  }
}

/** Dernière réponse (fraîche ≤ 1 h, ou ≤ 24 h en repli) de SasPay ; partagée avec les retraits. */
export async function currentSnapshot(
  env: Env,
  log: Logger,
  now: number,
): Promise<Snapshot | null> {
  if (snapshot !== null && now - snapshot.at < FRESH_MS) return snapshot;
  let client: SaspayClient;
  try {
    client = saspayClientFor(env, log);
  } catch (err) {
    log.error('deposit.provider_config_invalid', { err });
    return snapshot !== null && now - snapshot.at < STALE_MS ? snapshot : null;
  }
  inflight ??= refresh(client, log).finally(() => {
    inflight = null;
  });
  const fresh = await inflight;
  if (fresh !== null) return fresh;
  return snapshot !== null && now - snapshot.at < STALE_MS ? snapshot : null;
}

export async function getDepositOptions(
  env: Env,
  log: Logger,
  country: CountryCode,
  now: number = Date.now(),
): Promise<DepositOptions> {
  const ref = getCountry(country);
  const snap = await currentSnapshot(env, log, now);
  const degraded = snap === null;
  const networks: DepositNetworkOption[] = [];

  for (const net of ref.networks) {
    let min = DEPOSIT_MIN_XOF;
    let max = DEPOSIT_MAX_XOF;
    let otpInstructions: string | null = null;
    if (snap !== null) {
      const active = snap.networks.some((n) => n.code === net.code && n.isActive);
      const rate = snap.rates.find((r) => r.countryCode === country && r.networkCode === net.code);
      if (!active || !rate?.payinAvailable) continue;
      if (rate.minAmount !== null) min = Math.max(min, rate.minAmount);
      if (rate.maxAmount !== null) max = Math.min(max, rate.maxAmount);
      if (net.otpMode === 'before_payment') otpInstructions = rate.otpInstructions;
    }
    if (min > max) continue;
    networks.push({ code: net.code, name: net.name, otp: net.otpMode, otpInstructions, min, max });
  }

  return {
    country,
    currency: 'XOF',
    min: DEPOSIT_MIN_XOF,
    max: DEPOSIT_MAX_XOF,
    degraded,
    checkoutFallback: degraded || networks.length === 0,
    notice: country === 'NE' ? 'airtel_only' : null,
    networks,
  };
}
