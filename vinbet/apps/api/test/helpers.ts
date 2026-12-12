import { env } from 'cloudflare:workers';
import { createApp } from '../src/app.ts';
import { RETIRED_PHONE_PREFIX, resetAuthData } from '../src/dev/reset.ts';
import type { Env } from '../src/env.ts';
import { closeSql, createSql, type Sql } from '../src/lib/db.ts';
import { FAKE_TURNSTILE_OK_TOKEN } from '../src/providers/turnstile/index.ts';
import { clearFakeSmsOutbox, lastFakeSms } from '../src/providers/sms/fake.ts';

/** Faux binding ASSETS : le build du front n'est pas requis pour tester l'API. */
export function fakeAssets(
  html = '<!doctype html><html lang="fr"><head></head><body>x</body></html>',
) {
  return {
    fetch(request: Request): Promise<Response> {
      const path = new URL(request.url).pathname;
      if (path === '/service-worker.js') {
        return Promise.resolve(
          new Response('self.addEventListener("fetch",()=>{})', {
            headers: { 'content-type': 'text/javascript' },
          }),
        );
      }
      return Promise.resolve(
        new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8' } }),
      );
    },
  };
}

export function testEnv(overrides: Partial<Env> = {}): Env {
  // Pas de limitation de débit par défaut (les bindings partagent un compteur entre tests) :
  // les tests de limitation fournissent leur propre limiteur.
  const base: Record<string, unknown> = { ...(env as unknown as Env) };
  delete base.HEALTH_LIMITER;
  delete base.AUTH_LIMITER;
  delete base.READ_LIMITER;
  delete base.WITHDRAWAL_LIMITER;
  delete base.GAME_LIMITER;
  delete base.BET_LIMITER;
  return {
    ...(base as unknown as Env),
    ASSETS: fakeAssets(),
    APP_ENV: 'local',
    APP_ORIGIN: 'http://localhost:5173',
    ...overrides,
  };
}

const app = createApp();

export function call(path: string, init: RequestInit = {}, overrides: Partial<Env> = {}) {
  const ctx = {
    waitUntil: () => undefined,
    passThroughOnException: () => undefined,
  } as unknown as ExecutionContext;
  return app.request(path, init, testEnv(overrides), ctx);
}

/* ------------------------------ Auth : aides de test ------------------------------ */

export const ORIGIN = 'http://localhost:5173';
export const BF_PHONE = '70123456';
export const BF_E164 = '+22670123456';

/** Connexion directe à la base de test (hors application). */
export async function withSql<T>(fn: (sql: Sql) => Promise<T>): Promise<T> {
  const sql = createSql(env as unknown as Env);
  try {
    return await fn(sql);
  } finally {
    await closeSql(sql);
  }
}

/** Remet l'authentification à zéro (`audit_log` et le grand livre sont en ajout seul : jamais vidés). */
export async function resetDb(): Promise<void> {
  await withSql(async (sql) => {
    await resetAuthData(sql);
  });
  clearFakeSmsOutbox();
}

export interface PostOptions {
  ip?: string;
  cookie?: string;
  origin?: string | null;
  overrides?: Partial<Env>;
  headers?: Record<string, string>;
}

export function post(path: string, body: unknown, opts: PostOptions = {}) {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    'cf-connecting-ip': opts.ip ?? '198.51.100.1',
    ...opts.headers,
  };
  if (opts.origin !== null) headers.origin = opts.origin ?? ORIGIN;
  if (opts.cookie) headers.cookie = opts.cookie;
  return call(
    path,
    { method: 'POST', headers, body: typeof body === 'string' ? body : JSON.stringify(body) },
    opts.overrides,
  );
}

export function patch(path: string, body: unknown, opts: PostOptions = {}) {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    'cf-connecting-ip': opts.ip ?? '198.51.100.1',
    origin: ORIGIN,
  };
  if (opts.cookie) headers.cookie = opts.cookie;
  return call(path, { method: 'PATCH', headers, body: JSON.stringify(body) }, opts.overrides);
}

export function get(path: string, opts: PostOptions = {}) {
  const headers: Record<string, string> = { 'cf-connecting-ip': opts.ip ?? '198.51.100.1' };
  if (opts.cookie) headers.cookie = opts.cookie;
  return call(path, { headers }, opts.overrides);
}

export interface Started {
  challengeId: string;
  code: string;
}

/** `otp/start` (Turnstile OK) puis lecture du code dans le faux SMS. */
export async function startOtp(
  phone = BF_PHONE,
  country = 'BF',
  opts: PostOptions = {},
): Promise<Started & { res: Response }> {
  const res = await post(
    '/api/auth/otp/start',
    { country, phone, turnstileToken: FAKE_TURNSTILE_OK_TOKEN },
    opts,
  );
  if (res.status !== 200) return { res, challengeId: '', code: '' };
  const body = await res.clone().json<{ challengeId: string }>();
  const sms = lastFakeSms(phoneToE164(country, phone));
  const code = /([0-9]{6})/.exec(sms?.text ?? '')?.[1] ?? '';
  return { res, challengeId: body.challengeId, code };
}

function phoneToE164(country: string, national: string): string {
  const calling: Record<string, string> = {
    BF: '226',
    CI: '225',
    BJ: '229',
    TG: '228',
    SN: '221',
    ML: '223',
    NE: '227',
  };
  return `+${calling[country] ?? ''}${national.replace(/\D/g, '')}`;
}

/** Inscription complète : renvoie le cookie de session (`nom=valeur`). */
export async function signIn(
  phone = BF_PHONE,
  country = 'BF',
  opts: PostOptions = {},
): Promise<{ cookie: string; setCookie: string; userId: string; isNewUser: boolean }> {
  const s = await startOtp(phone, country, opts);
  if (s.res.status !== 200) throw new Error(`otp/start a répondu ${s.res.status}`);
  const res = await post(
    '/api/auth/otp/verify',
    { challengeId: s.challengeId, code: s.code },
    opts,
  );
  if (res.status !== 200) throw new Error(`otp/verify a répondu ${res.status}`);
  const setCookie = res.headers.get('set-cookie') ?? '';
  const body = await res.json<{ user: { id: string }; isNewUser: boolean }>();
  return {
    cookie: setCookie.split(';')[0] ?? '',
    setCookie,
    userId: body.user.id,
    isNewUser: body.isNewUser,
  };
}

/** Vieillit de `seconds` tous les défis OTP (simule l'écoulement du temps, sans attente réelle). */
export async function ageChallenges(seconds: number): Promise<void> {
  await withSql(async (sql) => {
    await sql`
      UPDATE otp_challenges
         SET created_at = created_at - make_interval(secs => ${seconds}),
             expires_at = expires_at - make_interval(secs => ${seconds}),
             resend_available_at = resend_available_at - make_interval(secs => ${seconds})`;
  });
}

export async function errorCode(res: Response): Promise<string | undefined> {
  const body = await res.clone().json<{ error?: { code?: string } }>();
  return body.error?.code;
}

export async function errorDetails(res: Response): Promise<Record<string, unknown> | undefined> {
  const body = await res.clone().json<{ error?: { details?: Record<string, unknown> } }>();
  return body.error?.details;
}

export async function count(table: 'users' | 'otp_challenges' | 'sessions'): Promise<number> {
  return withSql(async (sql) => {
    // Les utilisateurs « retirés » par `resetDb` (numéro +999…) ne comptent pas.
    const rows =
      table === 'users'
        ? await sql<{ n: number }[]>`
            SELECT count(*)::int AS n FROM users WHERE phone_e164 NOT LIKE ${RETIRED_PHONE_PREFIX + '%'}`
        : table === 'otp_challenges'
          ? // Les défis de retrait servent de preuve (clé étrangère) et survivent à `resetDb`.
            await sql<
              { n: number }[]
            >`SELECT count(*)::int AS n FROM otp_challenges WHERE purpose = 'auth'`
          : await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM ${sql(table)}`;
    return rows[0]?.n ?? 0;
  });
}

export function smsCount(phone: string): boolean {
  return lastFakeSms(phone) !== undefined;
}
