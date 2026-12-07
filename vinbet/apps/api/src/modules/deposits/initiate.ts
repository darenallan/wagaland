import { DEPOSIT_PENDING_TTL_MINUTES } from '@vinbet/shared/limits';
import type { Env } from '../../env.ts';
import type { Sql } from '../../lib/db.ts';
import type { Logger } from '../../lib/logger.ts';
import { ProviderError, type SaspayClient } from '../../providers/saspay/index.ts';
import { writeAudit } from '../audit/audit.ts';
import {
  networkInfo,
  returnUrlFor,
  safeRedirectUrl,
  technicalEmail,
  type DepositRow,
} from './model.ts';

export interface DepositDeps {
  readonly sql: Sql;
  readonly env: Env;
  readonly log: Logger;
  readonly client: SaspayClient;
}

export interface Payer {
  readonly userId: string;
  readonly firstName: string;
  readonly lastName: string;
  readonly country: string;
}

/**
 * - `pending` : SasPay a accepté, le dépôt est `PENDING` ;
 * - `rejected` : refus définitif (4xx métier, échec immédiat), dépôt `FAILED` ;
 * - `unavailable` : SasPay indisponible ou réponse inexploitable, dépôt `FAILED` ;
 * - `uncertain` : délai dépassé ou conflit, SasPay a PEUT-ÊTRE traité : le dépôt reste `INITIATING` (doc 08 § 5).
 */
export type InitiationOutcome = 'pending' | 'rejected' | 'unavailable' | 'uncertain';

export type FailureReason =
  'initiation_failed' | 'initiation_timeout' | 'provider_failed' | 'provider_cancelled';

/** `INITIATING | PENDING → FAILED` (dépôt + audit dans la même transaction). */
export async function failDeposit(
  sql: Sql,
  depositId: string,
  from: 'INITIATING' | 'PENDING',
  reason: FailureReason,
): Promise<boolean> {
  return sql.begin(async (tx) => {
    const rows = await tx<{ user_id: string; network: string | null; amount: number }[]>`
      UPDATE deposits SET status = 'FAILED', reason = ${reason}
       WHERE id = ${depositId} AND status = ${from}
       RETURNING user_id, network, amount`;
    const row = rows[0];
    if (!row) return false;
    await writeAudit(tx, {
      actorType: 'system',
      action: 'deposit.failed',
      subjectType: 'deposit',
      subjectId: depositId,
      metadata: { reason, network: row.network, amount: row.amount },
    });
    return true;
  });
}

async function markPending(
  sql: Sql,
  depositId: string,
  ids: { paymentId?: string; sessionId?: string; redirectUrl: string | null },
): Promise<void> {
  await sql`
    UPDATE deposits
       SET status = 'PENDING',
           saspay_payment_id = ${ids.paymentId ?? null},
           provider_session_id = ${ids.sessionId ?? null},
           redirect_url = ${ids.redirectUrl},
           expires_at = now() + make_interval(mins => ${DEPOSIT_PENDING_TTL_MINUTES})
     WHERE id = ${depositId} AND status = 'INITIATING'`;
}

/**
 * Appelle SasPay pour un dépôt `INITIATING` (création, ou rejeu du cron avec la MÊME clé
 * d'idempotence = l'id du dépôt) et enregistre le résultat. Aucun appel réseau dans une transaction.
 */
export async function initiateWithProvider(
  deps: DepositDeps,
  row: DepositRow,
  payer: Payer,
  options: { otp?: string; replayOnTransientError: boolean },
): Promise<InitiationOutcome> {
  const { sql, env, log, client } = deps;
  const email = technicalEmail(payer.userId, env.SASPAY_CUSTOMER_EMAIL_DOMAIN);
  const returnUrl = returnUrlFor(env, row.id);

  const attempt = async (): Promise<{
    paymentId?: string;
    sessionId?: string;
    url: string | null;
    status: string;
  }> => {
    if (row.method === 'checkout') {
      const session = await client.createCheckoutSession({
        depositId: row.id,
        amount: row.amount,
        country: payer.country,
        email,
        name: `${payer.firstName} ${payer.lastName}`,
        returnUrl,
        expiresAt: new Date(Date.now() + DEPOSIT_PENDING_TTL_MINUTES * 60_000),
      });
      return { sessionId: session.sessionId, url: session.checkoutUrl, status: 'PENDING' };
    }
    const network = row.network;
    if (network === null) throw new ProviderError('invalid_response');
    const res = await client.initPayment({
      depositId: row.id,
      amount: row.amount,
      country: payer.country,
      network,
      phone: row.payer_phone,
      firstName: payer.firstName,
      lastName: payer.lastName,
      email,
      returnUrl,
      ...(options.otp === undefined ? {} : { otp: options.otp }),
    });
    return { paymentId: res.paymentId, url: res.checkoutUrl, status: res.status };
  };

  let result: Awaited<ReturnType<typeof attempt>>;
  try {
    try {
      result = await attempt();
    } catch (err) {
      const transient =
        err instanceof ProviderError && (err.kind === 'unavailable' || err.kind === 'rate_limited');
      if (!transient || !options.replayOnTransientError) throw err;
      result = await attempt(); // un seul rejeu immédiat, même clé d'idempotence
    }
  } catch (err) {
    const kind = err instanceof ProviderError ? err.kind : 'unavailable';
    log.warn('deposit.initiation_failed', { depositId: row.id, kind, err });
    if (kind === 'timeout' || kind === 'conflict') return 'uncertain';
    await failDeposit(sql, row.id, 'INITIATING', 'initiation_failed');
    if (kind === 'rejected') return 'rejected';
    // auth, invalid_response, unavailable, rate_limited : problème de notre côté ou de SasPay.
    if (kind === 'auth' || kind === 'invalid_response')
      log.error('deposit.provider_misconfigured', { kind });
    return 'unavailable';
  }

  if (result.status === 'FAILED' || result.status === 'CANCELLED') {
    await failDeposit(sql, row.id, 'INITIATING', 'provider_failed');
    return 'rejected';
  }
  let redirectUrl: string | null = null;
  if (result.url !== null) {
    redirectUrl = safeRedirectUrl(result.url, env.APP_ENV);
    if (redirectUrl === null) {
      log.error('deposit.unsafe_redirect_url', { depositId: row.id });
      await failDeposit(sql, row.id, 'INITIATING', 'initiation_failed');
      return 'unavailable';
    }
  }
  await markPending(sql, row.id, {
    ...(result.paymentId === undefined ? {} : { paymentId: result.paymentId }),
    ...(result.sessionId === undefined ? {} : { sessionId: result.sessionId }),
    redirectUrl,
  });
  return 'pending';
}

/** Le réseau exige-t-il un OTP AVANT le paiement (non conservé : le rejeu du cron est alors impossible) ? */
export function needsPrepaymentOtp(network: string | null): boolean {
  return network !== null && networkInfo(network)?.network.otpMode === 'before_payment';
}
