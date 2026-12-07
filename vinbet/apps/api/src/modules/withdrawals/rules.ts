import {
  WITHDRAWAL_MAX_OPEN,
  WITHDRAWAL_MAX_PER_DAY_XOF,
  WITHDRAWAL_MAX_PER_HOUR,
  WITHDRAWAL_MIN_XOF,
} from '@vinbet/shared/limits';
import { formatXof } from '@vinbet/shared/money';
import type { Env } from '../../env.ts';
import type { Queryable } from '../../lib/db.ts';
import { AppError } from '../../lib/errors.ts';
import type { Logger } from '../../lib/logger.ts';
import { sha256 } from '../../lib/crypto.ts';
import type { SessionUser } from '../auth/session.ts';
import { getWithdrawalOptions } from './options.ts';
import { isPaused } from './model.ts';

const HEX = '0123456789abcdef';

/** `sha256("withdrawal|<réseau>|<montant>")` : lie le code step-up à CE retrait (doc 08 § 19). */
export async function intentHash(network: string, amount: number): Promise<Uint8Array> {
  return sha256(new TextEncoder().encode(`withdrawal|${network}|${String(amount)}`));
}

export function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => `${HEX[b >> 4] ?? ''}${HEX[b & 15] ?? ''}`).join('');
}

/**
 * Contrôles qui ne dépendent PAS de la base de retraits (hors transaction, appel éventuel à SasPay pour la liste
 * des réseaux) : interrupteur d'urgence, réseau proposé, plage du montant.
 */
export async function assertRequestAllowed(
  env: Env,
  sql: Queryable,
  log: Logger,
  user: SessionUser['user'],
  request: { readonly amount: number; readonly network: string },
): Promise<void> {
  if (isPaused(env)) throw new AppError('withdrawals_paused');
  const options = await getWithdrawalOptions(env, sql, log, user);
  const net = options.networks.find((n) => n.code === request.network);
  if (!net) throw new AppError('network_unavailable');
  if (request.amount < net.min || request.amount > net.max) {
    throw new AppError('amount_out_of_range', {
      message: `Le montant doit être compris entre ${formatXof(net.min)} et ${formatXof(net.max)}.`,
      details: { min: net.min, max: net.max },
    });
  }
}

/**
 * Limites qui dépendent de l'état en base (doc 08 § 16) : retraits ouverts, demandes de l'heure, total du jour (UTC),
 * solde disponible. À appeler avec le verrou du joueur (création) ou sans (envoi du code : simple pré-contrôle).
 */
export async function assertLimits(tx: Queryable, userId: string, amount: number): Promise<void> {
  const [counts] = await tx<{ open: number; hour: number; day: number }[]>`
    SELECT count(*) FILTER (WHERE status IN ('HELD', 'APPROVED', 'SENDING', 'PENDING', 'UNKNOWN', 'REVIEW'))::int AS open,
           count(*) FILTER (WHERE created_at > now() - interval '1 hour')::int AS hour,
           coalesce(sum(amount) FILTER (
             WHERE created_at >= (date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')
               AND status NOT IN ('FAILED', 'REJECTED', 'CANCELLED')), 0)::bigint AS day
      FROM withdrawals WHERE user_id = ${userId}`;
  if ((counts?.open ?? 0) >= WITHDRAWAL_MAX_OPEN) throw new AppError('too_many_open_withdrawals');
  if ((counts?.hour ?? 0) >= WITHDRAWAL_MAX_PER_HOUR) {
    throw new AppError('rate_limited', {
      details: { retryAfterSeconds: 3600 },
    });
  }
  const remaining = WITHDRAWAL_MAX_PER_DAY_XOF - (counts?.day ?? 0);
  if (amount > remaining) {
    throw new AppError('amount_out_of_range', {
      message: 'Vous avez atteint la limite de retrait du jour.',
      details: { min: WITHDRAWAL_MIN_XOF, max: Math.max(0, remaining), daily: true },
    });
  }
  const rows = await tx<{ balance: number }[]>`
    SELECT balance FROM ledger_accounts WHERE user_id = ${userId} AND kind = 'user_cash'`;
  if ((rows[0]?.balance ?? 0) < amount) throw new AppError('insufficient_funds');
}
