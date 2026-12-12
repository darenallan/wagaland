import type { CreateWithdrawalBody, Withdrawal } from '@vinbet/shared/schemas';
import type { Env, PayoutQueueMessage } from '../../env.ts';
import type { Sql, Tx } from '../../lib/db.ts';
import { AppError } from '../../lib/errors.ts';
import type { Logger } from '../../lib/logger.ts';
import { writeAudit } from '../audit/audit.ts';
import type { SessionUser } from '../auth/session.ts';
import { getSystemAccounts, getUserAccounts } from '../wallet/accounts.ts';
import { withdrawalHoldEntry } from '../wallet/operations.ts';
import { postEntry } from '../wallet/post-entry.ts';
import {
  envXof,
  loadWithdrawal,
  toWithdrawalView,
  withdrawalColumns,
  type WithdrawalRow,
} from './model.ts';
import { assertLimits, assertRequestAllowed, intentHash, toHex } from './rules.ts';
import { consumeWithdrawalChallenge } from './step-up.ts';

const AUTO_APPROVE_MAX_DEFAULT = 50_000;
const AUTO_APPROVE_DAILY_MAX_DEFAULT = 100_000;

export interface CreateWithdrawalResult {
  readonly withdrawal: Withdrawal;
  /** `true` : la même `Idempotency-Key` et le même corps ont rejoué un retrait existant (HTTP 200, pas 201). */
  readonly replayed: boolean;
}

/**
 * Décision d'approbation (doc 08 § 20, W-3), prise dans la transaction de création : montant ≤ plafond,
 * cumul auto-approuvé des 24 h glissantes + ce montant ≤ plafond journalier, ET le joueur a déjà un retrait `PAID`.
 */
async function decideApproval(
  tx: Tx,
  env: Env,
  userId: string,
  amount: number,
): Promise<'auto' | 'manual'> {
  if (amount > envXof(env.WITHDRAWAL_AUTO_APPROVE_MAX, AUTO_APPROVE_MAX_DEFAULT)) return 'manual';
  const [stats] = await tx<{ paid: number; auto24h: number }[]>`
    SELECT count(*) FILTER (WHERE status = 'PAID')::int AS paid,
           coalesce(sum(amount) FILTER (
             WHERE approval = 'auto' AND approved_at > now() - interval '24 hours'
               AND status NOT IN ('FAILED', 'REJECTED', 'CANCELLED')), 0)::bigint AS auto24h
      FROM withdrawals WHERE user_id = ${userId}`;
  if ((stats?.paid ?? 0) === 0) return 'manual'; // jamais d'auto-approbation du premier retrait (W-6)
  const dailyMax = envXof(env.WITHDRAWAL_AUTO_APPROVE_DAILY_MAX, AUTO_APPROVE_DAILY_MAX_DEFAULT);
  return (stats?.auto24h ?? 0) + amount <= dailyMax ? 'auto' : 'manual';
}

/**
 * Création d'un retrait (doc 08 § 19, W-5) : UNE transaction — verrou du joueur, rejeu idempotent, limites, solde,
 * vérification du code step-up, blocage de l'argent, insertion, décision d'approbation, audit. Un code faux consomme
 * un essai et ne crée RIEN. Aucun appel réseau dans la transaction ; la mise en file se fait après le COMMIT.
 */
export async function createWithdrawal(
  deps: {
    sql: Sql;
    env: Env;
    log: Logger;
  },
  user: SessionUser['user'],
  body: CreateWithdrawalBody,
  clientKey: string,
  requestId: string,
): Promise<CreateWithdrawalResult> {
  const { sql, env, log } = deps;
  await assertRequestAllowed(env, sql, log, user, body);
  const intent = await intentHash(body.network, body.amount);
  const hashHex = toHex(intent);

  type Opened =
    { kind: 'ok'; row: WithdrawalRow; replayed: boolean } | { kind: 'refused'; error: AppError };

  const opened = await sql.begin(async (tx): Promise<Opened> => {
    await tx`SELECT id FROM users WHERE id = ${user.id} FOR UPDATE`;

    const existing = await tx<(WithdrawalRow & { same_request: boolean })[]>`
      SELECT ${withdrawalColumns(tx)}, request_hash = decode(${hashHex}, 'hex') AS same_request
        FROM withdrawals WHERE user_id = ${user.id} AND client_key = ${clientKey}`;
    const previous = existing[0];
    if (previous) {
      if (!previous.same_request) throw new AppError('idempotency_conflict');
      return { kind: 'ok', row: previous, replayed: true };
    }

    await assertLimits(tx, user.id, body.amount);

    const refusal = await consumeWithdrawalChallenge(tx, {
      pepper: env.OTP_PEPPER,
      userId: user.id,
      challengeId: body.challengeId,
      code: body.code,
      intent,
      requestId,
    });
    if (refusal) return { kind: 'refused', error: refusal };

    const [{ id } = { id: '' }] = await tx<{ id: string }[]>`SELECT gen_random_uuid() AS id`;
    if (id === '') throw new Error('gen_random_uuid sans résultat');
    const ctx = { user: await getUserAccounts(tx, user.id), system: await getSystemAccounts(tx) };
    const hold = await postEntry(tx, withdrawalHoldEntry(ctx, id, body.amount));

    const inserted = await tx<WithdrawalRow[]>`
      INSERT INTO withdrawals
        (id, user_id, client_key, request_hash, otp_challenge_id, beneficiary_phone, country, network,
         amount, hold_entry_id)
      VALUES (${id}, ${user.id}, ${clientKey}, decode(${hashHex}, 'hex'), ${body.challengeId},
              ${user.phone}, ${user.country}, ${body.network}, ${body.amount}, ${hold.entryId})
      RETURNING ${withdrawalColumns(tx)}`;
    let row = inserted[0];
    if (!row) throw new Error('INSERT withdrawals sans ligne');
    await writeAudit(tx, {
      actorType: 'user',
      actorId: user.id,
      action: 'withdrawal.requested',
      subjectType: 'withdrawal',
      subjectId: id,
      requestId,
      metadata: { network: body.network, amount: body.amount },
    });

    if ((await decideApproval(tx, env, user.id, body.amount)) === 'auto') {
      const approved = await tx<WithdrawalRow[]>`
        UPDATE withdrawals SET status = 'APPROVED', approval = 'auto', approved_at = now()
         WHERE id = ${id} AND status = 'HELD'
        RETURNING ${withdrawalColumns(tx)}`;
      row = approved[0] ?? row;
      await writeAudit(tx, {
        actorType: 'system',
        action: 'withdrawal.approved',
        subjectType: 'withdrawal',
        subjectId: id,
        requestId,
        metadata: { approval: 'auto', amount: body.amount },
      });
    }
    return { kind: 'ok', row, replayed: false };
  });

  if (opened.kind === 'refused') throw opened.error;
  if (!opened.replayed && opened.row.status === 'APPROVED') {
    await enqueueWithdrawal(env, sql, log, opened.row.id);
  }
  const fresh = await loadWithdrawal(sql, opened.row.id);
  return { withdrawal: toWithdrawalView(fresh ?? opened.row), replayed: opened.replayed };
}

/**
 * Mise en file de l'ordre d'un retrait `APPROVED` (modèle « outbox »). Une mise en file perdue n'est pas une perte :
 * le cron `*\/5` repère tout `APPROVED` jamais ou plus récemment mis en file et le replace. Renvoie `false` si la
 * file est absente ou indisponible.
 */
export async function enqueueWithdrawal(
  env: Env,
  sql: Sql,
  log: Logger,
  withdrawalId: string,
): Promise<boolean> {
  const queue = env.PAYOUT_QUEUE;
  if (queue === undefined) return false;
  const message: PayoutQueueMessage = { v: 1, withdrawalId };
  try {
    await queue.send(message);
    await sql`UPDATE withdrawals SET enqueued_at = now() WHERE id = ${withdrawalId} AND status IN ('APPROVED', 'SENDING', 'UNKNOWN')`;
    return true;
  } catch (err) {
    log.error('withdrawal.enqueue_failed', { withdrawalId, err });
    return false;
  }
}
