import {
  DEPOSIT_MAX_OPEN,
  DEPOSIT_MAX_PER_HOUR_PER_PAYER,
  DEPOSIT_MAX_PER_HOUR_PER_USER,
  DEPOSIT_MAX_XOF,
  DEPOSIT_MIN_XOF,
} from '@vinbet/shared/limits';
import { formatXof } from '@vinbet/shared/money';
import { validatePhone } from '@vinbet/shared/phone';
import type { CreateDepositBody, Deposit } from '@vinbet/shared/schemas';
import { sha256 } from '../../lib/crypto.ts';
import { AppError } from '../../lib/errors.ts';
import { writeAudit } from '../audit/audit.ts';
import type { SessionUser } from '../auth/session.ts';
import { getDepositOptions } from './options.ts';
import { depositColumns, loadDeposit, toDepositView, type DepositRow } from './model.ts';
import { initiateWithProvider, type DepositDeps } from './initiate.ts';

const HEX = '0123456789abcdef';
function toBytes(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

export interface CreateResult {
  readonly deposit: Deposit;
  /** `true` : la même `Idempotency-Key` et le même corps ont rejoué un dépôt existant (HTTP 200, pas 201). */
  readonly replayed: boolean;
}

/**
 * Création d'un dépôt (doc 08 §§ 4 et 5, doc 05 § 3 quater). Ordre : validations sans effet → transaction
 * d'ouverture (verrou du joueur, idempotence, limites, INSERT) → appel SasPay HORS transaction → résultat.
 */
export async function createDeposit(
  deps: DepositDeps,
  user: SessionUser['user'],
  body: CreateDepositBody,
  clientKey: string,
  requestId: string,
): Promise<CreateResult> {
  const { sql, env, log } = deps;
  if (user.firstName === null || user.lastName === null) throw new AppError('profile_incomplete');

  // 1. Numéro débité : mobile valide DU PAYS DU COMPTE (mêmes règles et mêmes codes qu'à la connexion).
  const phone = validatePhone(user.country, body.phone);
  if (!phone.ok) {
    throw new AppError(
      phone.code,
      phone.hint === undefined ? {} : { details: { hint: phone.hint } },
    );
  }
  if (phone.country !== user.country) throw new AppError('phone_invalid');

  // 2. Réseau et plage de montant (cache de 1 h, repli statique si SasPay est injoignable).
  const options = await getDepositOptions(env, log, user.country);
  const method = body.network === undefined ? 'checkout' : 'softpay';
  let min = DEPOSIT_MIN_XOF;
  let max = DEPOSIT_MAX_XOF;
  let otpMode: 'none' | 'before_payment' | 'after_push' = 'none';
  if (body.network === undefined) {
    if (!options.checkoutFallback) throw new AppError('network_unavailable');
    if (body.otp !== undefined)
      throw new AppError('validation_failed', { details: { fields: ['otp'] } });
  } else {
    const net = options.networks.find((n) => n.code === body.network);
    if (!net) throw new AppError('network_unavailable');
    min = net.min;
    max = net.max;
    otpMode = net.otp;
  }
  if (body.amount < min || body.amount > max) {
    throw new AppError('amount_out_of_range', {
      message: `Le montant doit être compris entre ${formatXof(min)} et ${formatXof(max)}.`,
      details: { min, max },
    });
  }
  if (otpMode === 'before_payment' && body.otp === undefined)
    throw new AppError('prepayment_otp_required');
  if (otpMode !== 'before_payment' && body.otp !== undefined) {
    throw new AppError('validation_failed', { details: { fields: ['otp'] } });
  }

  // 3. Transaction d'ouverture : le verrou du joueur sérialise ses créations simultanées.
  const hash = await sha256(
    toBytes(`${method}|${body.network ?? ''}|${body.amount}|${phone.e164}`),
  );
  const hashHex = Array.from(hash, (b) => `${HEX[b >> 4] ?? ''}${HEX[b & 15] ?? ''}`).join('');
  const opened = await sql.begin(async (tx): Promise<{ row: DepositRow; replayed: boolean }> => {
    await tx`SELECT id FROM users WHERE id = ${user.id} FOR UPDATE`;

    const existing = await tx<(DepositRow & { same_request: boolean })[]>`
      SELECT ${depositColumns(tx)}, request_hash = decode(${hashHex}, 'hex') AS same_request
        FROM deposits WHERE user_id = ${user.id} AND client_key = ${clientKey}`;
    const previous = existing[0];
    if (previous) {
      if (!previous.same_request) throw new AppError('idempotency_conflict');
      return { row: previous, replayed: true };
    }

    const [counts] = await tx<{ open: number; hour: number; payer: number }[]>`
      SELECT count(*) FILTER (WHERE user_id = ${user.id} AND status IN ('INITIATING', 'PENDING'))::int AS open,
             count(*) FILTER (WHERE user_id = ${user.id})::int AS hour,
             count(*) FILTER (WHERE payer_phone = ${phone.e164})::int AS payer
        FROM deposits
       WHERE created_at > now() - interval '1 hour'
          OR (user_id = ${user.id} AND status IN ('INITIATING', 'PENDING'))`;
    if ((counts?.open ?? 0) >= DEPOSIT_MAX_OPEN) throw new AppError('too_many_open_deposits');
    if (
      (counts?.hour ?? 0) >= DEPOSIT_MAX_PER_HOUR_PER_USER ||
      (counts?.payer ?? 0) >= DEPOSIT_MAX_PER_HOUR_PER_PAYER
    ) {
      throw new AppError('rate_limited', { details: { retryAfterSeconds: 3600 } });
    }

    const inserted = await tx<DepositRow[]>`
      INSERT INTO deposits (user_id, client_key, request_hash, payer_phone, method, network, amount)
      VALUES (${user.id}, ${clientKey}, decode(${hashHex}, 'hex'), ${phone.e164}, ${method},
              ${body.network ?? null}, ${body.amount})
      RETURNING ${depositColumns(tx)}`;
    const row = inserted[0];
    if (!row) throw new Error('INSERT deposits sans ligne');
    await writeAudit(tx, {
      actorType: 'user',
      actorId: user.id,
      action: 'deposit.created',
      subjectType: 'deposit',
      subjectId: row.id,
      requestId,
      metadata: { network: body.network ?? null, amount: body.amount, method },
    });
    return { row, replayed: false };
  });

  if (opened.replayed) return { deposit: toDepositView(opened.row), replayed: true };

  // 4. SasPay, hors transaction.
  const outcome = await initiateWithProvider(
    deps,
    opened.row,
    { userId: user.id, firstName: user.firstName, lastName: user.lastName, country: user.country },
    {
      ...(body.otp === undefined ? {} : { otp: body.otp }),
      replayOnTransientError: true,
    },
  );
  if (outcome === 'rejected') throw new AppError('deposit_rejected');
  if (outcome === 'unavailable') throw new AppError('deposit_provider_unavailable');

  const fresh = await loadDeposit(sql, opened.row.id);
  if (!fresh) throw new Error('dépôt introuvable après création');
  return { deposit: toDepositView(fresh), replayed: false };
}
