import { COUNTRIES, type CountryCode, type MobileNetwork } from '@vinbet/shared/countries';
import { maskE164 } from '@vinbet/shared/phone';
import type { Deposit, DepositFailureCode, DepositNextAction } from '@vinbet/shared/schemas';
import type { AppEnvName, Env } from '../../env.ts';
import type { Queryable } from '../../lib/db.ts';

/** Ligne de `deposits` (colonnes lues par l'application ; `request_hash` et `client_key` restent en base). */
export interface DepositRow {
  id: string;
  user_id: string;
  method: 'softpay' | 'checkout';
  network: string | null;
  amount: number;
  payer_phone: string;
  status: 'INITIATING' | 'PENDING' | 'CREDITED' | 'FAILED' | 'EXPIRED' | 'REVIEW';
  reason: string | null;
  saspay_payment_id: string | null;
  provider_session_id: string | null;
  redirect_url: string | null;
  debited_amount: number | null;
  fee_amount: number | null;
  otp_attempts: number;
  otp_confirmed_at: Date | null;
  expires_at: Date | null;
  last_verified_at: Date | null;
  credited_at: Date | null;
  created_at: Date;
}

/** Fragment SQL des colonnes de `DepositRow`. */
export function depositColumns(sql: Queryable) {
  return sql`id, user_id, method, network, amount, payer_phone, status, reason, saspay_payment_id,
    provider_session_id, redirect_url, debited_amount, fee_amount, otp_attempts, otp_confirmed_at,
    expires_at, last_verified_at, credited_at, created_at`;
}

export async function loadDeposit(sql: Queryable, id: string): Promise<DepositRow | null> {
  const rows = await sql<
    DepositRow[]
  >`SELECT ${depositColumns(sql)} FROM deposits WHERE id = ${id}`;
  return rows[0] ?? null;
}

/** Réseau du référentiel et son pays, d'après le code SasPay (les codes sont uniques entre pays). */
export function networkInfo(
  code: string,
): { readonly country: CountryCode; readonly network: MobileNetwork } | undefined {
  for (const country of COUNTRIES) {
    const network = country.networks.find((n) => n.code === code);
    if (network) return { country: country.iso2, network };
  }
  return undefined;
}

/** `u-<uuid sans tirets>@<domaine>` : adresse technique exigée par SasPay, jamais stockée (doc 08 § 5.1). */
export function technicalEmail(userId: string, domain: string): string {
  return `u-${userId.replace(/-/g, '')}@${domain}`;
}

/** URL de retour après paiement : l'écran de suivi du dépôt lui-même (doc 11 § 2 quater). */
export function returnUrlFor(env: Pick<Env, 'APP_ORIGIN'>, depositId: string): string {
  return `${env.APP_ORIGIN.trim().replace(/\/+$/, '')}/caisse/depot/${depositId}`;
}

/**
 * Une `checkout_url` reçue de SasPay n'est transmise au front que si elle est sûre (doc 08 § 5.2,
 * doc 13 § V4 ter) : `https:` (ou `http://localhost` en local), ≤ 2 048 caractères, sans identifiants.
 */
export function safeRedirectUrl(raw: string, appEnv: AppEnvName): string | null {
  if (raw.length === 0 || raw.length > 2048) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.username !== '' || url.password !== '') return null;
  if (url.protocol === 'https:') return url.toString();
  const localHost = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
  return appEnv === 'local' && url.protocol === 'http:' && localHost ? url.toString() : null;
}

/** `INITIATING` est présenté comme `PENDING` (doc 05 § 3 quater). */
function publicStatus(status: DepositRow['status']): Deposit['status'] {
  return status === 'INITIATING' ? 'PENDING' : status;
}

function nextActionOf(row: DepositRow): DepositNextAction {
  if (row.status !== 'PENDING' && row.status !== 'INITIATING') return 'none';
  if (row.redirect_url !== null) return 'redirect';
  const info = row.network === null ? undefined : networkInfo(row.network);
  if (info?.network.otpMode === 'after_push' && row.otp_confirmed_at === null) return 'confirm_otp';
  return 'wait';
}

function failureCodeOf(row: DepositRow): DepositFailureCode | null {
  if (row.status !== 'FAILED') return null;
  switch (row.reason) {
    case 'initiation_failed':
    case 'initiation_timeout':
    case 'provider_failed':
    case 'provider_cancelled':
      return row.reason;
    default:
      return null;
  }
}

/** Représentation publique d'un dépôt : aucun identifiant SasPay, aucun numéro en clair (doc 05 § 3 quater). */
export function toDepositView(row: DepositRow): Deposit {
  const open = row.status === 'PENDING' || row.status === 'INITIATING';
  return {
    id: row.id,
    method: row.method,
    network: row.network,
    amount: row.amount,
    phoneMasked: maskE164(row.payer_phone),
    status: publicStatus(row.status),
    nextAction: nextActionOf(row),
    redirectUrl: open ? row.redirect_url : null,
    failureCode: failureCodeOf(row),
    debited: row.status === 'CREDITED' ? row.debited_amount : null,
    fee: row.status === 'CREDITED' ? row.fee_amount : null,
    expiresAt: row.expires_at ? row.expires_at.toISOString() : null,
    createdAt: row.created_at.toISOString(),
    creditedAt: row.credited_at ? row.credited_at.toISOString() : null,
  };
}
