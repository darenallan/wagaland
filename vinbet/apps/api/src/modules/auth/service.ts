import type { CountryCode } from '@vinbet/shared/countries';
import { maskE164 } from '@vinbet/shared/phone';
import { hmacSha256, randomOtp, timingSafeEqual } from '../../lib/crypto.ts';
import type { Queryable, Sql } from '../../lib/db.ts';
import { AppError } from '../../lib/errors.ts';
import type { Logger } from '../../lib/logger.ts';
import type { SmsProvider } from '../../providers/sms/index.ts';
import { writeAudit } from '../audit/audit.ts';
import {
  IP_FREE_SENDS_PER_HOUR,
  LOCKED_CHALLENGES_BEFORE_BLOCK,
  ipDelaySeconds,
  phoneDelaySeconds,
} from './delays.ts';
import { otpSmsText } from './sms-text.ts';
import { createSession, revokeByToken, type NewSession } from './session.ts';

const OTP_TTL_SECONDS = 300;
const MAX_ATTEMPTS = 5;

export interface StartResult {
  readonly challengeId: string;
  readonly country: CountryCode;
  readonly phoneMasked: string;
  readonly expiresAt: string;
  readonly resendAvailableAt: string;
}

export async function otpHash(
  pepper: string,
  challengeId: string,
  code: string,
): Promise<Uint8Array> {
  return hmacSha256(pepper, `${challengeId}:${code}`);
}

interface PhoneStats {
  n: number;
  latest_resend: Date | null;
  retry_seconds: number | null;
}

/**
 * Contrôle des délais progressifs (doc 06 § 2) : à appeler DANS la transaction qui détient le
 * verrou du numéro, avant toute écriture.
 */
export type ChallengePurpose = 'auth' | 'withdrawal';

export async function enforceDelays(
  tx: Queryable,
  phone: string,
  ipHash: Uint8Array,
  purpose: ChallengePurpose = 'auth',
): Promise<number> {
  // 1) Blocage du numéro : 3 défis verrouillés en 1 h → bloqué jusqu'à ce que le 3e plus récent sorte de la fenêtre.
  const locked = await tx<{ retry: number }[]>`
    SELECT ceil(extract(epoch FROM (created_at + interval '1 hour') - now()))::int AS retry
      FROM otp_challenges
     WHERE phone_e164 = ${phone} AND purpose = ${purpose} AND status = 'LOCKED' AND created_at > now() - interval '1 hour'
     ORDER BY created_at DESC OFFSET ${LOCKED_CHALLENGES_BEFORE_BLOCK - 1} LIMIT 1`;
  if (locked[0]) {
    throw new AppError('otp_rate_limited', {
      details: { retryAfterSeconds: Math.max(1, locked[0].retry) },
    });
  }

  // 2) Délai progressif par numéro (24 h glissantes) : on lit le `resend_available_at` du dernier défi.
  const phoneRows = await tx<PhoneStats[]>`
    SELECT (SELECT count(*)::int FROM otp_challenges
             WHERE phone_e164 = ${phone} AND purpose = ${purpose} AND created_at > now() - interval '24 hours') AS n,
           (SELECT resend_available_at FROM otp_challenges
             WHERE phone_e164 = ${phone} AND purpose = ${purpose} AND created_at > now() - interval '24 hours'
             ORDER BY created_at DESC LIMIT 1) AS latest_resend,
           (SELECT ceil(extract(epoch FROM resend_available_at - now()))::int FROM otp_challenges
             WHERE phone_e164 = ${phone} AND purpose = ${purpose} AND created_at > now() - interval '24 hours'
             ORDER BY created_at DESC LIMIT 1) AS retry_seconds`;
  const stats = phoneRows[0] ?? { n: 0, latest_resend: null, retry_seconds: null };
  if (stats.retry_seconds !== null && stats.retry_seconds > 0) {
    throw new AppError('otp_resend_too_soon', {
      details: { retryAfterSeconds: stats.retry_seconds },
    });
  }

  // 3) Délai progressif par IP : 10 envois libres / heure, puis 1 min, 2 min, 5 min, 15 min, 1 h.
  const ipRows = await tx<{ m: number; since_last: number | null }[]>`
    SELECT count(*)::int AS m,
           extract(epoch FROM now() - max(created_at))::float8 AS since_last
      FROM otp_challenges
     WHERE ip_hash = ${ipHash} AND purpose = ${purpose} AND created_at > now() - interval '1 hour'`;
  const ip = ipRows[0];
  const m = ip?.m ?? 0;
  if (m >= IP_FREE_SENDS_PER_HOUR && ip?.since_last !== null && ip?.since_last !== undefined) {
    const wait = ipDelaySeconds(m);
    const remaining = Math.ceil(wait - ip.since_last);
    if (remaining > 0)
      throw new AppError('otp_rate_limited', { details: { retryAfterSeconds: remaining } });
  }

  return stats.n;
}

/**
 * `POST /api/auth/otp/start` — après validation du numéro et de Turnstile (faites par la route).
 * Aucun SMS avant le contrôle des délais ; le rang d'envoi consommé n'est jamais rendu.
 */
export async function startOtp(args: {
  sql: Sql;
  sms: SmsProvider;
  log: Logger;
  pepper: string;
  phone: string;
  country: CountryCode;
  ipHash: Uint8Array;
  requestId: string;
}): Promise<StartResult> {
  const { sql, sms, log, pepper, phone, country, ipHash } = args;
  const challengeId = crypto.randomUUID();
  const code = randomOtp();
  const codeHash = await otpHash(pepper, challengeId, code);

  const created = await sql.begin(async (tx) => {
    // Sérialise les demandes concurrentes pour un même numéro.
    await tx`SELECT pg_advisory_xact_lock(hashtextextended(${phone}, 0))`;
    const n = await enforceDelays(tx, phone, ipHash);
    const nextDelay = phoneDelaySeconds(n + 1);
    await tx`
      UPDATE otp_challenges SET status = 'SUPERSEDED'
       WHERE phone_e164 = ${phone} AND purpose = 'auth' AND status = 'PENDING'`;
    const rows = await tx<{ expires_at: Date; resend_available_at: Date }[]>`
      INSERT INTO otp_challenges
        (id, phone_e164, country_iso2, code_hash, ip_hash, max_attempts, expires_at, resend_available_at)
      VALUES (${challengeId}, ${phone}, ${country}, ${codeHash}, ${ipHash}, ${MAX_ATTEMPTS},
              now() + make_interval(secs => ${OTP_TTL_SECONDS}),
              now() + make_interval(secs => ${nextDelay}))
      RETURNING expires_at, resend_available_at`;
    const row = rows[0];
    if (!row) throw new Error('otp_challenge_insert_failed');
    await writeAudit(tx, {
      actorType: 'system',
      action: 'auth.otp_started',
      subjectType: 'otp_challenge',
      subjectId: challengeId,
      requestId: args.requestId,
      metadata: { challengeId, country },
    });
    return row;
  });

  try {
    await sms.send({ to: phone, text: otpSmsText(code), reference: challengeId });
  } catch (err) {
    // Le défi est inutilisable ; le rang d'envoi reste consommé (anti-abus).
    await sql`UPDATE otp_challenges SET status = 'EXPIRED' WHERE id = ${challengeId} AND status = 'PENDING'`;
    log.error('otp.sms_failed', { err, country });
    throw new AppError('sms_unavailable');
  }

  // Surveillance non bloquante du volume par pays (pas de plafond, doc 06 § 2).
  log.info('otp.volume', { country });

  return {
    challengeId,
    country,
    phoneMasked: maskE164(phone),
    expiresAt: created.expires_at.toISOString(),
    resendAvailableAt: created.resend_available_at.toISOString(),
  };
}

/* ------------------------------ Vérification ------------------------------ */

interface ChallengeRow {
  id: string;
  phone_e164: string;
  country_iso2: CountryCode;
  code_hash: Uint8Array;
  status: 'PENDING' | 'VERIFIED' | 'EXPIRED' | 'LOCKED' | 'SUPERSEDED';
  attempts: number;
  max_attempts: number;
  expired: boolean;
}

interface UserRow {
  id: string;
  phone_e164: string;
  country_iso2: CountryCode;
  first_name: string | null;
  last_name: string | null;
  status: 'PENDING_PROFILE' | 'ACTIVE' | 'SUSPENDED';
  created_at: Date;
}

export interface VerifyOutcome {
  readonly user: {
    id: string;
    phone: string;
    country: CountryCode;
    firstName: string | null;
    lastName: string | null;
    status: 'PENDING_PROFILE' | 'ACTIVE';
    createdAt: string;
  };
  readonly isNewUser: boolean;
  readonly session: NewSession;
}

interface Refusal {
  error: AppError;
}

/**
 * `POST /api/auth/otp/verify`. Les refus sont PERSISTÉS (compteur d'essais, verrouillage) avant
 * d'être levés : on renvoie donc l'erreur depuis la transaction, on ne la lève qu'après le commit.
 */
export async function verifyOtp(args: {
  sql: Sql;
  log: Logger;
  pepper: string;
  requestId: string;
  challengeId: string;
  code: string;
  ipHash: Uint8Array;
  userAgent: string | null;
  previousToken: string | null;
}): Promise<VerifyOutcome> {
  const { sql, pepper, challengeId, code } = args;

  const result = await sql.begin(async (tx): Promise<VerifyOutcome | Refusal> => {
    const rows = await tx<ChallengeRow[]>`
      SELECT id, phone_e164, country_iso2, code_hash, status, attempts, max_attempts,
             (now() >= expires_at) AS expired
        FROM otp_challenges WHERE id = ${challengeId} FOR UPDATE`;
    const ch = rows[0];
    // Défi inconnu : même réponse qu'un code faux, sans `attemptsLeft`.
    if (!ch) return { error: new AppError('otp_invalid') };

    if (ch.status === 'VERIFIED' || ch.status === 'SUPERSEDED')
      return { error: new AppError('otp_invalid') };
    if (ch.status === 'LOCKED') return { error: new AppError('otp_locked') };
    if (ch.status === 'EXPIRED') return { error: new AppError('otp_expired') };
    if (ch.expired) {
      await tx`UPDATE otp_challenges SET status = 'EXPIRED' WHERE id = ${ch.id}`;
      return { error: new AppError('otp_expired') };
    }

    const expected = await otpHash(pepper, ch.id, code);
    if (!timingSafeEqual(expected, new Uint8Array(ch.code_hash))) {
      const attempts = ch.attempts + 1;
      const locked = attempts >= ch.max_attempts;
      await tx`
        UPDATE otp_challenges SET attempts = ${attempts}, status = ${locked ? 'LOCKED' : 'PENDING'}
         WHERE id = ${ch.id}`;
      const attemptsLeft = ch.max_attempts - attempts;
      await writeAudit(tx, {
        actorType: 'system',
        action: locked ? 'auth.otp_locked' : 'auth.otp_failed',
        subjectType: 'otp_challenge',
        subjectId: ch.id,
        requestId: args.requestId,
        metadata: { challengeId: ch.id, attemptsLeft },
      });
      if (locked) return { error: new AppError('otp_locked') };
      return { error: new AppError('otp_invalid', { details: { attemptsLeft } }) };
    }

    await tx`UPDATE otp_challenges SET status = 'VERIFIED', verified_at = now() WHERE id = ${ch.id}`;

    // Inscription concurrente sûre : INSERT … ON CONFLICT DO NOTHING puis SELECT.
    const inserted = await tx<UserRow[]>`
      INSERT INTO users (phone_e164, country_iso2) VALUES (${ch.phone_e164}, ${ch.country_iso2})
      ON CONFLICT (phone_e164) DO NOTHING
      RETURNING id, phone_e164, country_iso2, first_name, last_name, status, created_at`;
    const isNewUser = inserted.length > 0;
    const userRows = isNewUser
      ? inserted
      : await tx<UserRow[]>`
          SELECT id, phone_e164, country_iso2, first_name, last_name, status, created_at
            FROM users WHERE phone_e164 = ${ch.phone_e164}`;
    const user = userRows[0];
    if (!user) throw new Error('user_upsert_failed');

    if (user.status === 'SUSPENDED') {
      await writeAudit(tx, {
        actorType: 'system',
        action: 'auth.login_refused',
        subjectType: 'user',
        subjectId: user.id,
        requestId: args.requestId,
        metadata: { reason: 'suspended' },
      });
      return { error: new AppError('account_suspended') };
    }

    await tx`
      INSERT INTO auth_identities (user_id, type, identifier, verified_at)
      VALUES (${user.id}, 'phone', ${user.phone_e164}, now())
      ON CONFLICT (type, identifier) DO NOTHING`;
    await tx`UPDATE users SET last_login_at = now() WHERE id = ${user.id}`;

    // Nouveau jeton à chaque connexion ; l'ancienne session de ce navigateur est révoquée.
    if (args.previousToken !== null) await revokeByToken(tx, args.previousToken, 'rotated');
    const session = await createSession(tx, {
      userId: user.id,
      userAgent: args.userAgent,
      ipHash: args.ipHash,
    });

    const base = {
      actorType: 'user',
      actorId: user.id,
      subjectType: 'user',
      subjectId: user.id,
      requestId: args.requestId,
      metadata: { challengeId: ch.id, country: user.country_iso2 },
    } as const;
    await writeAudit(tx, { ...base, action: 'auth.otp_verified' });
    if (isNewUser) await writeAudit(tx, { ...base, action: 'user.created' });
    await writeAudit(tx, { ...base, action: 'auth.login' });

    return {
      user: {
        id: user.id,
        phone: user.phone_e164,
        country: user.country_iso2,
        firstName: user.first_name,
        lastName: user.last_name,
        status: user.status,
        createdAt: user.created_at.toISOString(),
      },
      isNewUser,
      session,
    };
  });

  if ('error' in result) throw result.error;
  return result;
}
