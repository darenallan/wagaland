import { getCookie } from 'hono/cookie';
import type { Context } from 'hono';
import { createMiddleware } from 'hono/factory';
import type { CountryCode } from '@vinbet/shared/countries';
import type { Env, HonoEnv } from '../../env.ts';
import { randomToken, sha256 } from '../../lib/crypto.ts';
import type { Queryable } from '../../lib/db.ts';
import { AppError } from '../../lib/errors.ts';

/** Valeurs chiffrées : doc 06 § 2. */
export const IDLE_DAYS = 7;
export const ABSOLUTE_DAYS = 30;
export const LAST_SEEN_REFRESH_SECONDS = 300;

export interface SessionUser {
  readonly sessionId: string;
  readonly user: {
    readonly id: string;
    readonly phone: string;
    readonly country: CountryCode;
    readonly firstName: string | null;
    readonly lastName: string | null;
    readonly status: 'PENDING_PROFILE' | 'ACTIVE';
    readonly createdAt: string;
  };
}

export function cookieName(env: Pick<Env, 'APP_ENV'>): string {
  return env.APP_ENV === 'local' ? 'vb_sid' : '__Host-vb_sid';
}

/** `Set-Cookie` de session (doc 06 § 5). Hors local : `__Host-`, `Secure`, sans `Domain`. */
export function sessionCookie(
  env: Pick<Env, 'APP_ENV'>,
  token: string,
  maxAgeSeconds: number,
): string {
  const secure = env.APP_ENV === 'local' ? '' : '; Secure';
  return `${cookieName(env)}=${token}; HttpOnly${secure}; SameSite=Lax; Path=/; Max-Age=${Math.max(0, Math.floor(maxAgeSeconds))}`;
}

export function clearedSessionCookie(env: Pick<Env, 'APP_ENV'>): string {
  return sessionCookie(env, '', 0);
}

/** Jeton présenté par le navigateur, s'il a la forme attendue (43 caractères base64url). */
export function readToken(c: Context<HonoEnv>): string | null {
  const raw = getCookie(c, cookieName(c.env));
  return raw !== undefined && /^[A-Za-z0-9_-]{43}$/.test(raw) ? raw : null;
}

export async function hashToken(token: string): Promise<Uint8Array> {
  return sha256(token);
}

export interface NewSession {
  readonly token: string;
  readonly maxAgeSeconds: number;
}

/** Crée une session ; seul le SHA-256 du jeton est stocké. */
export async function createSession(
  sql: Queryable,
  args: { userId: string; userAgent: string | null; ipHash: Uint8Array },
): Promise<NewSession> {
  const token = randomToken();
  const tokenHash = await hashToken(token);
  const ua = args.userAgent === null ? null : args.userAgent.slice(0, 200);
  await sql`
    INSERT INTO sessions (user_id, token_hash, idle_expires_at, absolute_expires_at, user_agent, ip_hash)
    VALUES (${args.userId}, ${tokenHash}, now() + make_interval(days => ${IDLE_DAYS}),
            now() + make_interval(days => ${ABSOLUTE_DAYS}), ${ua}, ${args.ipHash})`;
  return { token, maxAgeSeconds: ABSOLUTE_DAYS * 86400 };
}

interface SessionRow {
  session_id: string;
  seconds_since_seen: number;
  id: string;
  phone_e164: string;
  country_iso2: CountryCode;
  first_name: string | null;
  last_name: string | null;
  status: 'PENDING_PROFILE' | 'ACTIVE';
  created_at: Date;
}

/**
 * Charge la session depuis la base à CHAQUE requête (révocation immédiate, doc 06 § 5).
 * Valide si : non révoquée, idle et absolu non dépassés, compte non suspendu.
 */
export async function loadSession(sql: Queryable, token: string): Promise<SessionUser | null> {
  const tokenHash = await hashToken(token);
  const rows = await sql<SessionRow[]>`
    SELECT s.id AS session_id,
           extract(epoch FROM now() - s.last_seen_at)::float8 AS seconds_since_seen,
           u.id, u.phone_e164, u.country_iso2, u.first_name, u.last_name, u.status, u.created_at
      FROM sessions s JOIN users u ON u.id = s.user_id
     WHERE s.token_hash = ${tokenHash}
       AND s.revoked_at IS NULL
       AND now() < s.idle_expires_at
       AND now() < s.absolute_expires_at
       AND u.status <> 'SUSPENDED'`;
  const row = rows[0];
  if (!row) return null;
  if (row.seconds_since_seen >= LAST_SEEN_REFRESH_SECONDS) {
    // Au plus une écriture / 5 min ; l'inactivité glisse mais ne dépasse jamais la durée absolue.
    await sql`
      UPDATE sessions
         SET last_seen_at = now(),
             idle_expires_at = LEAST(now() + make_interval(days => ${IDLE_DAYS}), absolute_expires_at)
       WHERE id = ${row.session_id}`;
  }
  return {
    sessionId: row.session_id,
    user: {
      id: row.id,
      phone: row.phone_e164,
      country: row.country_iso2,
      firstName: row.first_name,
      lastName: row.last_name,
      status: row.status,
      createdAt: row.created_at.toISOString(),
    },
  };
}

/** Révoque la session portant ce jeton (idempotent). Renvoie l'id de session révoquée, s'il y en a une. */
export async function revokeByToken(
  sql: Queryable,
  token: string,
  reason: 'logout' | 'rotated',
): Promise<string | null> {
  const tokenHash = await hashToken(token);
  const rows = await sql<{ id: string }[]>`
    UPDATE sessions SET revoked_at = now(), revoked_reason = ${reason}
     WHERE token_hash = ${tokenHash} AND revoked_at IS NULL
     RETURNING id`;
  return rows[0]?.id ?? null;
}

/** Exige une session valide (tout statut sauf `SUSPENDED`). Nécessite `withDb` en amont. */
export const requireSession = createMiddleware<HonoEnv>(async (c, next) => {
  const token = readToken(c);
  const session = token === null ? null : await loadSession(c.get('sql'), token);
  if (!session) throw new AppError('unauthenticated');
  c.set('auth', session);
  await next();
});

/** À poser APRÈS `requireSession` sur toute route métier : un profil incomplet n'y a pas accès (doc 06 § 7). */
export const requireActive = createMiddleware<HonoEnv>(async (c, next) => {
  if (c.get('auth').user.status !== 'ACTIVE') throw new AppError('profile_incomplete');
  await next();
});
