import { formatXof } from '@vinbet/shared/money';
import type { StartWithdrawalOtpBody, StartWithdrawalOtpResult } from '@vinbet/shared/schemas';
import { randomOtp, timingSafeEqual } from '../../lib/crypto.ts';
import type { Queryable, Sql } from '../../lib/db.ts';
import { AppError } from '../../lib/errors.ts';
import type { Env } from '../../env.ts';
import type { Logger } from '../../lib/logger.ts';
import type { SmsProvider } from '../../providers/sms/index.ts';
import { writeAudit } from '../audit/audit.ts';
import { phoneDelaySeconds } from '../auth/delays.ts';
import { enforceDelays, otpHash } from '../auth/service.ts';
import type { SessionUser } from '../auth/session.ts';
import { assertLimits, assertRequestAllowed, intentHash } from './rules.ts';

const OTP_TTL_SECONDS = 300;
const MAX_ATTEMPTS = 5;

/** SMS du code de retrait : le code d'abord, le montant ensuite (le joueur voit ce qu'il autorise). */
export function withdrawalSmsText(code: string, amount: number): string {
  return `Code VinBet : ${code} pour retirer ${formatXof(amount)}. Valable 5 min. Ne le partagez avec personne.`;
}

/**
 * `POST /api/withdrawals/otp` (doc 08 § 19, étape 2). Valide la demande puis envoie un code AU NUMÉRO VÉRIFIÉ du
 * compte, lié à `sha256("withdrawal|<réseau>|<montant>")`. Les délais progressifs sont comptés séparément de la
 * connexion (`purpose = 'withdrawal'`) ; aucun SMS n'est envoyé avant leur contrôle.
 */
export async function startWithdrawalOtp(args: {
  sql: Sql;
  env: Env;
  sms: SmsProvider;
  log: Logger;
  user: SessionUser['user'];
  body: StartWithdrawalOtpBody;
  ipHash: Uint8Array;
  requestId: string;
}): Promise<StartWithdrawalOtpResult> {
  const { sql, env, sms, log, user, body } = args;
  await assertRequestAllowed(env, sql, log, user, body);

  const challengeId = crypto.randomUUID();
  const code = randomOtp();
  const codeHash = await otpHash(env.OTP_PEPPER, challengeId, code);
  const intent = await intentHash(body.network, body.amount);

  const created = await sql.begin(async (tx) => {
    // Même sérialisation que la connexion, mais dans un espace de verrous propre aux retraits.
    await tx`SELECT pg_advisory_xact_lock(hashtextextended(${`withdrawal:${user.phone}`}, 0))`;
    await assertLimits(tx, user.id, body.amount);
    const n = await enforceDelays(tx, user.phone, args.ipHash, 'withdrawal');
    const nextDelay = phoneDelaySeconds(n + 1);
    await tx`
      UPDATE otp_challenges SET status = 'SUPERSEDED'
       WHERE user_id = ${user.id} AND purpose = 'withdrawal' AND status = 'PENDING'`;
    const rows = await tx<{ expires_at: Date; resend_available_at: Date }[]>`
      INSERT INTO otp_challenges
        (id, phone_e164, country_iso2, purpose, user_id, intent_hash, code_hash, ip_hash,
         max_attempts, expires_at, resend_available_at)
      VALUES (${challengeId}, ${user.phone}, ${user.country}, 'withdrawal', ${user.id}, ${intent},
              ${codeHash}, ${args.ipHash}, ${MAX_ATTEMPTS},
              now() + make_interval(secs => ${OTP_TTL_SECONDS}),
              now() + make_interval(secs => ${nextDelay}))
      RETURNING expires_at, resend_available_at`;
    const row = rows[0];
    if (!row) throw new Error('withdrawal_otp_insert_failed');
    await writeAudit(tx, {
      actorType: 'user',
      actorId: user.id,
      action: 'withdrawal.otp_started',
      subjectType: 'otp_challenge',
      subjectId: challengeId,
      requestId: args.requestId,
      metadata: { challengeId, network: body.network, amount: body.amount },
    });
    return row;
  });

  try {
    await sms.send({
      to: user.phone,
      text: withdrawalSmsText(code, body.amount),
      reference: challengeId,
    });
  } catch (err) {
    await sql`UPDATE otp_challenges SET status = 'EXPIRED' WHERE id = ${challengeId} AND status = 'PENDING'`;
    log.error('withdrawal.otp_sms_failed', { err, country: user.country });
    throw new AppError('sms_unavailable');
  }
  log.info('otp.volume', { country: user.country, purpose: 'withdrawal' });

  return {
    challengeId,
    resendAvailableAt: created.resend_available_at.toISOString(),
    expiresAt: created.expires_at.toISOString(),
  };
}

interface ChallengeRow {
  id: string;
  user_id: string | null;
  purpose: string;
  intent_hash: Uint8Array | null;
  code_hash: Uint8Array;
  status: 'PENDING' | 'VERIFIED' | 'EXPIRED' | 'LOCKED' | 'SUPERSEDED';
  attempts: number;
  max_attempts: number;
  expired: boolean;
}

/**
 * Vérifie le code step-up DANS la transaction de création (doc 08 § 19, étape 3) et le consomme (`VERIFIED`).
 * Un refus (code faux, expiré, verrouillé, autre intention, défi d'un autre joueur) est PERSISTÉ quand il y a lieu
 * (compteur d'essais, verrouillage) : on renvoie donc l'erreur au lieu de la lever, l'appelant la lève après le COMMIT.
 * Un défi qui n'est pas à ce joueur, pas de retrait ou d'une autre intention se présente comme un code invalide.
 */
export async function consumeWithdrawalChallenge(
  tx: Queryable,
  args: {
    pepper: string;
    userId: string;
    challengeId: string;
    code: string;
    intent: Uint8Array;
    requestId: string;
  },
): Promise<AppError | null> {
  const rows = await tx<ChallengeRow[]>`
    SELECT id, user_id, purpose, intent_hash, code_hash, status, attempts, max_attempts,
           (now() >= expires_at) AS expired
      FROM otp_challenges WHERE id = ${args.challengeId} FOR UPDATE`;
  const ch = rows[0];
  if (ch?.purpose !== 'withdrawal' || ch.user_id !== args.userId)
    return new AppError('otp_invalid');
  if (ch.status === 'VERIFIED' || ch.status === 'SUPERSEDED') return new AppError('otp_invalid');
  if (ch.status === 'LOCKED') return new AppError('otp_locked');
  if (ch.status === 'EXPIRED') return new AppError('otp_expired');
  if (ch.expired) {
    await tx`UPDATE otp_challenges SET status = 'EXPIRED' WHERE id = ${ch.id}`;
    return new AppError('otp_expired');
  }

  const expected = await otpHash(args.pepper, ch.id, args.code);
  const sameIntent =
    ch.intent_hash !== null && timingSafeEqual(args.intent, new Uint8Array(ch.intent_hash));
  const sameCode = timingSafeEqual(expected, new Uint8Array(ch.code_hash));
  if (!sameCode || !sameIntent) {
    // Une autre intention (montant ou réseau modifié après l'envoi du code) coûte aussi un essai.
    const attempts = ch.attempts + 1;
    const locked = attempts >= ch.max_attempts;
    await tx`
      UPDATE otp_challenges SET attempts = ${attempts}, status = ${locked ? 'LOCKED' : 'PENDING'}
       WHERE id = ${ch.id}`;
    const attemptsLeft = ch.max_attempts - attempts;
    await writeAudit(tx, {
      actorType: 'user',
      actorId: args.userId,
      action: locked ? 'withdrawal.otp_locked' : 'withdrawal.otp_failed',
      subjectType: 'otp_challenge',
      subjectId: ch.id,
      requestId: args.requestId,
      metadata: { challengeId: ch.id, attemptsLeft, intentMatches: sameIntent },
    });
    return locked
      ? new AppError('otp_locked')
      : new AppError('otp_invalid', { details: { attemptsLeft } });
  }

  await tx`UPDATE otp_challenges SET status = 'VERIFIED', verified_at = now() WHERE id = ${ch.id}`;
  return null;
}
