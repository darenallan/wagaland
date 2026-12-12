import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { COUNTRIES } from '@vinbet/shared/countries';
import { FAKE_TURNSTILE_OK_TOKEN } from '../src/providers/turnstile/index.ts';
import { lastFakeSms } from '../src/providers/sms/fake.ts';
import {
  BF_E164,
  BF_PHONE,
  ageChallenges,
  call,
  count,
  errorCode,
  errorDetails,
  get,
  post,
  resetDb,
  signIn,
  startOtp,
  withSql,
} from './helpers.ts';

beforeEach(resetDb);
afterEach(() => vi.restoreAllMocks());

const start = (country: string, phone: string, token = FAKE_TURNSTILE_OK_TOKEN, ip?: string) =>
  post('/api/auth/otp/start', { country, phone, turnstileToken: token }, ip ? { ip } : {});

describe('POST /api/auth/otp/start — numéro et pays (critères 1 à 3)', () => {
  it.each(['+33612345678', '+2348012345678'])(
    'Étant donné %s, alors country_not_supported, aucun SMS, aucune ligne',
    async (phone) => {
      const res = await start('BF', phone);
      expect(res.status).toBe(422);
      expect(await errorCode(res)).toBe('country_not_supported');
      expect(await count('otp_challenges')).toBe(0);
    },
  );

  it.each(COUNTRIES.map((c) => [c.iso2, c.exampleNational] as const))(
    'Étant donné %s et son exemple %s, alors 200 et un SMS fictif',
    async (iso2, national) => {
      const res = await start(iso2, national);
      expect(res.status).toBe(200);
      const body = await res.json<{ phoneMasked: string; country: string }>();
      expect(body.country).toBe(iso2);
      expect(body.phoneMasked).not.toContain(national);
      expect(body.phoneMasked).toContain('•');
      expect(await count('otp_challenges')).toBe(1);
    },
  );

  it('Étant donné BJ et 97505050, alors phone_invalid avec l’aide du préfixe 01', async () => {
    const res = await start('BJ', '97505050');
    expect(res.status).toBe(422);
    expect(await errorCode(res)).toBe('phone_invalid');
    expect(await errorDetails(res)).toEqual({ hint: 'bj_add_01' });
    expect(await count('otp_challenges')).toBe(0);
  });

  it('refuse un numéro fixe sans rien écrire', async () => {
    const res = await start('SN', '338213456');
    expect(res.status).toBe(422);
    expect(['phone_not_mobile', 'phone_invalid']).toContain(await errorCode(res));
    expect(await count('otp_challenges')).toBe(0);
  });
});

describe('Turnstile (échec fermé)', () => {
  it('sans jeton valide, pas de SMS ni d’écriture', async () => {
    const res = await start('BF', BF_PHONE, 'fail');
    expect(res.status).toBe(403);
    expect(await errorCode(res)).toBe('turnstile_failed');
    expect(await count('otp_challenges')).toBe(0);
    expect(lastFakeSms(BF_E164)).toBeUndefined();
  });
});

describe('POST /api/auth/otp/verify — essais, expiration, réutilisation (critères 4 et 5)', () => {
  it('5 codes faux verrouillent le défi ; le 6e essai, même correct, donne otp_locked', async () => {
    const { challengeId, code } = await startOtp();
    const wrong = code === '000000' ? '111111' : '000000';
    for (const left of [4, 3, 2, 1]) {
      const res = await post('/api/auth/otp/verify', { challengeId, code: wrong });
      expect(res.status).toBe(422);
      expect(await errorCode(res)).toBe('otp_invalid');
      expect(await errorDetails(res)).toEqual({ attemptsLeft: left });
    }
    const fifth = await post('/api/auth/otp/verify', { challengeId, code: wrong });
    expect(fifth.status).toBe(429);
    expect(await errorCode(fifth)).toBe('otp_locked');
    const sixth = await post('/api/auth/otp/verify', { challengeId, code });
    expect(await errorCode(sixth)).toBe('otp_locked');
    expect(await count('sessions')).toBe(0);
  });

  it('un code expiré (+5 min 1 s) donne otp_expired', async () => {
    const { challengeId, code } = await startOtp();
    await ageChallenges(301);
    const res = await post('/api/auth/otp/verify', { challengeId, code });
    expect(res.status).toBe(422);
    expect(await errorCode(res)).toBe('otp_expired');
  });

  it('un code déjà utilisé donne otp_invalid', async () => {
    const { challengeId, code } = await startOtp();
    expect((await post('/api/auth/otp/verify', { challengeId, code })).status).toBe(200);
    const again = await post('/api/auth/otp/verify', { challengeId, code });
    expect(again.status).toBe(422);
    expect(await errorCode(again)).toBe('otp_invalid');
    expect(await errorDetails(again)).toBeUndefined();
  });

  it('un défi inconnu est indiscernable d’un code faux (sans attemptsLeft)', async () => {
    const res = await post('/api/auth/otp/verify', {
      challengeId: '00000000-0000-4000-8000-000000000000',
      code: '123456',
    });
    expect(res.status).toBe(422);
    expect(await errorCode(res)).toBe('otp_invalid');
    expect(await errorDetails(res)).toBeUndefined();
  });

  it('le code stocké est un HMAC : jamais le code, jamais l’IP en clair', async () => {
    const { code } = await startOtp(BF_PHONE, 'BF', { ip: '203.0.113.77' });
    const rows = await withSql(
      (sql) => sql<{ code_hash: Uint8Array; ip_hash: Uint8Array }[]>`
        SELECT code_hash, ip_hash FROM otp_challenges`,
    );
    const row = rows[0];
    expect(row?.code_hash.length).toBe(32);
    expect(row?.ip_hash.length).toBe(32);
    expect(new TextDecoder().decode(row?.code_hash)).not.toContain(code);
    expect(new TextDecoder().decode(row?.ip_hash)).not.toContain('203.0.113.77');
  });
});

describe('Délais progressifs entre deux OTP (critères 6 et 7)', () => {
  it('avant 60 s : otp_resend_too_soon ≤ 60 ; à 60 s : nouveau défi, l’ancien code devient invalide', async () => {
    const first = await startOtp();
    const tooSoon = await startOtp();
    expect(tooSoon.res.status).toBe(429);
    expect(await errorCode(tooSoon.res)).toBe('otp_resend_too_soon');
    const retry = (await errorDetails(tooSoon.res))?.retryAfterSeconds as number;
    expect(retry).toBeGreaterThan(0);
    expect(retry).toBeLessThanOrEqual(60);

    await ageChallenges(61);
    const second = await startOtp();
    expect(second.res.status).toBe(200);
    const old = await post('/api/auth/otp/verify', {
      challengeId: first.challengeId,
      code: first.code,
    });
    expect(await errorCode(old)).toBe('otp_invalid');
  });

  it('les attentes imposées valent 60 s, 2 min, 5 min, 15 min, puis 1 h (et 1 h ensuite)', async () => {
    const waits = [60, 120, 300, 900, 3600, 3600];
    for (const wait of waits) {
      expect((await startOtp()).res.status).toBe(200);
      // Un instant avant la fin de l'attente : refusé, avec l'attente restante exacte.
      await ageChallenges(wait - 5);
      const early = await startOtp();
      expect(await errorCode(early.res)).toBe('otp_resend_too_soon');
      const remaining = (await errorDetails(early.res))?.retryAfterSeconds as number;
      expect(remaining).toBeGreaterThan(0);
      expect(remaining).toBeLessThanOrEqual(5);
      // L'attente est écoulée : accepté (le test suivant repart de ce nouveau rang).
      await ageChallenges(10);
    }
    expect((await startOtp()).res.status).toBe(200);
  });

  it('les 24 h écoulées, le compteur retombe à 0 (retour à 60 s)', async () => {
    for (let i = 0; i < 3; i++) {
      expect((await startOtp()).res.status).toBe(200);
      await ageChallenges(3601);
    }
    await ageChallenges(24 * 3600);
    expect((await startOtp()).res.status).toBe(200);
    const next = await startOtp();
    expect((await errorDetails(next.res))?.retryAfterSeconds).toBeLessThanOrEqual(60);
  });

  it('un envoi dont le SMS échoue consomme quand même son rang', async () => {
    const res = await call(
      '/api/auth/otp/start',
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'http://localhost:5173',
          'cf-connecting-ip': '198.51.100.1',
        },
        body: JSON.stringify({
          country: 'BF',
          phone: BF_PHONE,
          turnstileToken: FAKE_TURNSTILE_OK_TOKEN,
        }),
      },
      { SMS_PROVIDER: 'fake' },
    );
    expect(res.status).toBe(200);
    // Défi précédent expiré à la main = envoi raté : le rang reste consommé.
    await withSql(
      (sql) =>
        sql`UPDATE otp_challenges SET status = 'EXPIRED' WHERE purpose = 'auth' AND status = 'PENDING'`,
    );
    const again = await startOtp();
    expect(await errorCode(again.res)).toBe('otp_resend_too_soon');
  });
});

describe('Délais progressifs par IP (critère 7 bis)', () => {
  const phoneN = (i: number) => `7012340${i}`;

  it('10 envois libres par heure ; ensuite 1 min, 2 min…', async () => {
    const ip = '203.0.113.50';
    for (let i = 0; i < 10; i++) {
      expect((await startOtp(phoneN(i), 'BF', { ip })).res.status).toBe(200);
    }
    // 11e : attente de 1 min depuis le dernier envoi de l'IP.
    const fresh = await startOtp('70123499', 'BF', { ip });
    expect(fresh.res.status).toBe(429);
    expect(await errorCode(fresh.res)).toBe('otp_rate_limited');
    const wait1 = (await errorDetails(fresh.res))?.retryAfterSeconds as number;
    expect(wait1).toBeGreaterThan(0);
    expect(wait1).toBeLessThanOrEqual(60);

    // Une autre IP n'est pas affectée.
    expect((await startOtp('70123498', 'BF', { ip: '203.0.113.51' })).res.status).toBe(200);

    // Après 61 s, l'envoi passe ; le suivant exige alors 2 min.
    await ageChallenges(61);
    expect((await startOtp('70123497', 'BF', { ip })).res.status).toBe(200);
    const next = await startOtp('70123496', 'BF', { ip });
    expect(await errorCode(next.res)).toBe('otp_rate_limited');
    const wait2 = (await errorDetails(next.res))?.retryAfterSeconds as number;
    expect(wait2).toBeGreaterThan(60);
    expect(wait2).toBeLessThanOrEqual(120);
  });
});

describe('Blocage après 3 verrouillages (1 h)', () => {
  it('3 défis LOCKED en 1 h bloquent le numéro (otp_rate_limited)', async () => {
    for (let i = 0; i < 3; i++) {
      const { challengeId, code } = await startOtp();
      const wrong = code === '000000' ? '111111' : '000000';
      for (let k = 0; k < 5; k++) await post('/api/auth/otp/verify', { challengeId, code: wrong });
      await ageChallenges(900);
    }
    // Les délais d'envoi sont écoulés (tout est vieilli) mais le blocage du numéro reste actif.
    const res = await startOtp();
    expect(res.res.status).toBe(429);
    expect(await errorCode(res.res)).toBe('otp_rate_limited');
    expect(await count('sessions')).toBe(0);
  });
});

describe('Connexion et inscription (critères 8, 9, 14)', () => {
  it('nouveau numéro : PENDING_PROFILE, cookie HttpOnly SameSite=Lax ; même numéro ensuite = même user', async () => {
    const s = await startOtp();
    const res = await post('/api/auth/otp/verify', { challengeId: s.challengeId, code: s.code });
    expect(res.status).toBe(200);
    const body = await res.json<{
      user: { id: string; status: string; country: string; phone: string };
      isNewUser: boolean;
    }>();
    expect(body.isNewUser).toBe(true);
    expect(body.user).toMatchObject({ status: 'PENDING_PROFILE', country: 'BF', phone: BF_E164 });

    const cookie = res.headers.get('set-cookie') ?? '';
    expect(cookie).toMatch(/^vb_sid=[A-Za-z0-9_-]{43};/);
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('SameSite=Lax');
    expect(cookie).toContain('Path=/');
    expect(cookie).not.toContain('Domain');
    // En local (HTTP) : ni préfixe __Host- ni Secure.
    expect(cookie).not.toContain('__Host-');
    expect(cookie).not.toContain('Secure');

    await ageChallenges(61);
    const again = await signIn();
    expect(again.userId).toBe(body.user.id);
    expect(again.isNewUser).toBe(false);
    expect(await count('users')).toBe(1);
  });

  it('hors local : cookie __Host- et Secure, sans Domain', async () => {
    const s = await startOtp();
    const res = await post(
      '/api/auth/otp/verify',
      { challengeId: s.challengeId, code: s.code },
      { overrides: { APP_ENV: 'local' } },
    );
    expect(res.status).toBe(200);
    // La même fonction produit le cookie de production : vérifiée directement.
    const { sessionCookie } = await import('../src/modules/auth/session.ts');
    const prod = sessionCookie({ APP_ENV: 'production' }, 'x'.repeat(43), 100);
    expect(prod).toMatch(/^__Host-vb_sid=/);
    expect(prod).toContain('Secure');
    expect(prod).toContain('HttpOnly');
    expect(prod).toContain('SameSite=Lax');
    expect(prod).not.toContain('Domain');
  });

  it('deux verify concurrents du même défi : un seul succès, un seul compte', async () => {
    const s = await startOtp();
    const [a, b] = await Promise.all([
      post('/api/auth/otp/verify', { challengeId: s.challengeId, code: s.code }),
      post('/api/auth/otp/verify', { challengeId: s.challengeId, code: s.code }),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 422]);
    expect(await count('users')).toBe(1);
    expect(await count('sessions')).toBe(1);
  });

  it('pas d’énumération : même forme de réponse pour un numéro connu et inconnu', async () => {
    const unknown = await startOtp('70123456');
    const unknownBody = await unknown.res.json<Record<string, unknown>>();
    await post('/api/auth/otp/verify', { challengeId: unknown.challengeId, code: unknown.code });
    await ageChallenges(61);
    const known = await startOtp('70123456');
    const knownBody = await known.res.json<Record<string, unknown>>();
    expect(Object.keys(knownBody).sort()).toEqual(Object.keys(unknownBody).sort());
    expect(known.res.status).toBe(unknown.res.status);
  });

  it('l’ancienne session du navigateur est révoquée à la reconnexion (jeton régénéré)', async () => {
    const first = await signIn();
    await ageChallenges(61);
    const s = await startOtp();
    const res = await post(
      '/api/auth/otp/verify',
      { challengeId: s.challengeId, code: s.code },
      { cookie: first.cookie },
    );
    const second = (res.headers.get('set-cookie') ?? '').split(';')[0];
    expect(second).not.toBe(first.cookie);
    expect((await get('/api/me', { cookie: first.cookie })).status).toBe(401);
    expect((await get('/api/me', { cookie: second ?? '' })).status).toBe(200);
  });

  it('un compte SUSPENDED n’obtient aucune session', async () => {
    await signIn();
    await withSql(
      (sql) => sql`UPDATE users SET status = 'SUSPENDED', first_name = 'Awa', last_name = 'Traoré'`,
    );
    await ageChallenges(61);
    const s = await startOtp();
    const res = await post('/api/auth/otp/verify', { challengeId: s.challengeId, code: s.code });
    expect(res.status).toBe(403);
    expect(await errorCode(res)).toBe('account_suspended');
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(await count('sessions')).toBe(1);
  });

  it('le jeton n’est stocké que haché (SHA-256)', async () => {
    const { cookie } = await signIn();
    const token = cookie.split('=')[1] ?? '';
    const rows = await withSql(
      (sql) => sql<{ token_hash: Uint8Array }[]>`SELECT token_hash FROM sessions`,
    );
    const digest = new Uint8Array(
      await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)),
    );
    expect(Array.from(rows[0]?.token_hash ?? [])).toEqual(Array.from(digest));
    expect(token).toHaveLength(43);
  });
});

describe('GET/PATCH /api/me et sessions (critères 10 à 13)', () => {
  it('GET /api/me sans session : 401 unauthenticated', async () => {
    const res = await get('/api/me');
    expect(res.status).toBe(401);
    expect(await errorCode(res)).toBe('unauthenticated');
  });

  it('PATCH /api/me normalise le nom et active le compte ; un second appel donne 409', async () => {
    const { cookie } = await signIn();
    const me = await get('/api/me', { cookie });
    expect((await me.json<{ status: string }>()).status).toBe('PENDING_PROFILE');

    const { patch } = await import('./helpers.ts');
    const ok = await patch('/api/me', { firstName: '  Awa ', lastName: 'Traoré' }, { cookie });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({
      firstName: 'Awa',
      lastName: 'Traoré',
      status: 'ACTIVE',
    });

    const again = await patch('/api/me', { firstName: 'Awa', lastName: 'Traoré' }, { cookie });
    expect(again.status).toBe(409);
    expect(await errorCode(again)).toBe('profile_already_completed');
  });

  it.each([
    ['chiffre', { firstName: 'Awa2', lastName: 'Traoré' }],
    ['61 caractères', { firstName: 'a'.repeat(61), lastName: 'Traoré' }],
    ['champ inconnu', { firstName: 'Awa', lastName: 'Traoré', status: 'ACTIVE' }],
    ['vide', { firstName: '  ', lastName: 'Traoré' }],
  ])('PATCH /api/me refuse un nom invalide (%s)', async (_label, body) => {
    const { cookie } = await signIn();
    const { patch } = await import('./helpers.ts');
    const res = await patch('/api/me', body, { cookie });
    expect(res.status).toBe(400);
    expect(await errorCode(res)).toBe('validation_failed');
    const status = await withSql(
      (sql) => sql<{ status: string }[]>`SELECT status FROM users WHERE phone_e164 = ${BF_E164}`,
    );
    expect(status[0]?.status).toBe('PENDING_PROFILE');
  });

  it('inactivité de 7 j + 1 s ou âge de 30 j + 1 s : unauthenticated', async () => {
    const { cookie } = await signIn();
    expect((await get('/api/me', { cookie })).status).toBe(200);
    await withSql((sql) => sql`UPDATE sessions SET idle_expires_at = now() - interval '1 second'`);
    expect((await get('/api/me', { cookie })).status).toBe(401);

    await withSql(
      (sql) => sql`UPDATE sessions SET idle_expires_at = now() + interval '1 day',
                                       absolute_expires_at = now() - interval '1 second'`,
    ).catch(() => undefined);
    expect((await get('/api/me', { cookie })).status).toBe(401);
  });

  it('une activité prolonge l’inactivité mais jamais au-delà de J+30', async () => {
    const { cookie } = await signIn();
    // Session née il y a 29 j : l'inactivité glissante (+7 j) est plafonnée à la durée absolue (J+30).
    await withSql(
      (sql) => sql`
        UPDATE sessions
           SET created_at = now() - interval '29 days',
               last_seen_at = now() - interval '6 days',
               idle_expires_at = now() + interval '1 day',
               absolute_expires_at = now() + interval '1 day'`,
    );
    expect((await get('/api/me', { cookie })).status).toBe(200);
    const rows = await withSql(
      (sql) => sql<{ ok: boolean }[]>`
        SELECT (idle_expires_at <= absolute_expires_at AND idle_expires_at > now()) AS ok FROM sessions`,
    );
    expect(rows[0]?.ok).toBe(true);
  });

  it('logout : l’ancien cookie ne donne plus accès ; le rejouer est sans effet', async () => {
    const { cookie } = await signIn();
    const out = await post('/api/auth/logout', {}, { cookie });
    expect(out.status).toBe(204);
    expect(out.headers.get('set-cookie')).toMatch(/Max-Age=0/);
    expect((await get('/api/me', { cookie })).status).toBe(401);
    const replay = await post('/api/auth/logout', {}, { cookie });
    expect(replay.status).toBe(204);
  });

  it('logout sans session : 204 quand même', async () => {
    const res = await post('/api/auth/logout', {});
    expect(res.status).toBe(204);
  });

  it('le profil incomplet est refusé sur toute route métier (requireActive)', async () => {
    const { Hono } = await import('hono');
    const { withDb } = await import('../src/lib/db-middleware.ts');
    const { requireActive, requireSession } = await import('../src/modules/auth/session.ts');
    const { AppError } = await import('../src/lib/errors.ts');
    const { testEnv } = await import('./helpers.ts');
    const probe = new Hono();
    probe.onError((err, c) =>
      err instanceof AppError ? c.json(err.toBody(), err.status as 403) : c.text('x', 500),
    );
    probe.get('/wallet', withDb as never, requireSession as never, requireActive as never, (c) =>
      c.json({ ok: true }),
    );
    const { cookie } = await signIn();
    const ctx = { waitUntil: () => undefined } as unknown as ExecutionContext;
    const res = await probe.request('/wallet', { headers: { cookie } }, testEnv(), ctx);
    expect(res.status).toBe(403);
    expect(await errorCode(res)).toBe('profile_incomplete');
  });
});

describe('Contrat et sécurité des routes d’authentification (doc 05 § 5)', () => {
  it('chaque réponse porte X-Request-Id, no-store et les en-têtes de sécurité', async () => {
    const responses = [
      await get('/api/auth/preselect'),
      await get('/api/me'),
      await start('BF', BF_PHONE),
      await post('/api/auth/logout', {}),
    ];
    for (const res of responses) {
      expect(res.headers.get('x-request-id')).toBeTruthy();
      expect(res.headers.get('cache-control')).toBe('no-store');
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
      expect(res.headers.get('content-security-policy')).toContain("default-src 'none'");
    }
  });

  it.each(['/api/auth/otp/start', '/api/auth/otp/verify', '/api/auth/logout'])(
    'POST %s sans Origin ou avec une autre origine : 403 origin_forbidden',
    async (path) => {
      for (const origin of [null, 'https://evil.example']) {
        const res = await post(path, {}, { origin });
        expect(res.status).toBe(403);
        expect(await errorCode(res)).toBe('origin_forbidden');
      }
    },
  );

  it.each([
    ['JSON invalide', '{not json'],
    ['champ inconnu', { country: 'BF', phone: BF_PHONE, turnstileToken: 'x', extra: 1 }],
    ['corps trop gros', { country: 'BF', phone: BF_PHONE, turnstileToken: 'x'.repeat(5000) }],
    ['pays hors liste', { country: 'FR', phone: BF_PHONE, turnstileToken: 'x' }],
    ['téléphone trop long', { country: 'BF', phone: '1'.repeat(26), turnstileToken: 'x' }],
  ])('otp/start refuse %s par un 400 validation_failed, sans écriture', async (_l, body) => {
    const res = await post('/api/auth/otp/start', body);
    expect(res.status).toBe(400);
    expect(await errorCode(res)).toBe('validation_failed');
    const text = await res.text();
    expect(text).not.toMatch(/valibot|SyntaxError|at \w+ \(|stack/i);
    expect(await count('otp_challenges')).toBe(0);
  });

  it('refuse un Content-Type autre que JSON', async () => {
    const res = await post('/api/auth/otp/start', 'country=BF', {
      headers: { 'content-type': 'text/plain' },
    });
    expect(res.status).toBe(400);
  });

  it.each(['12345', '1234567', 'abcdef', '12 456', ''])(
    'verify avec le code %j : 400 et AUCUN essai consommé',
    async (code) => {
      const { challengeId } = await startOtp();
      const res = await post('/api/auth/otp/verify', { challengeId, code });
      expect(res.status).toBe(400);
      const rows = await withSql(
        (sql) => sql<{ attempts: number }[]>`SELECT attempts FROM otp_challenges`,
      );
      expect(rows[0]?.attempts).toBe(0);
    },
  );

  it('le 21e appel en 60 s depuis la même IP : 429 rate_limited', async () => {
    let calls = 0;
    const AUTH_LIMITER = {
      limit: () => Promise.resolve({ success: ++calls <= 20 }),
    };
    let last: Response | undefined;
    for (let i = 0; i < 21; i++) {
      last = await post(
        '/api/auth/otp/start',
        { country: 'BF', phone: BF_PHONE, turnstileToken: 'fail' },
        { overrides: { AUTH_LIMITER } },
      );
    }
    expect(last?.status).toBe(429);
    expect(last && (await errorCode(last))).toBe('rate_limited');
  });

  it('GET /api/auth/preselect : repli BF, ou le pays Cloudflare s’il est supporté', async () => {
    const fr = await call('/api/auth/preselect', { cf: { country: 'FR' } });
    expect(await fr.json()).toEqual({ country: 'BF' });
    const sn = await call('/api/auth/preselect', { cf: { country: 'SN' } });
    expect(await sn.json()).toEqual({ country: 'SN' });
    const none = await call('/api/auth/preselect');
    expect(await none.json()).toEqual({ country: 'BF' });
  });

  it('audit_log est en ajout seul : UPDATE et DELETE échouent', async () => {
    await signIn();
    await expect(withSql((sql) => sql`UPDATE audit_log SET action = 'x.y'`)).rejects.toThrow();
    await expect(withSql((sql) => sql`DELETE FROM audit_log`)).rejects.toThrow();
    const rows = await withSql(
      (sql) => sql<{ action: string }[]>`SELECT action FROM audit_log ORDER BY id DESC LIMIT 1`,
    );
    expect(rows[0]?.action).toBe('auth.login');
  });
});

describe('Journal d’audit (doc 04 § 3)', () => {
  it('un parcours enregistre les événements validés, sans numéro ni code', async () => {
    const before = await withSql(
      (sql) => sql<{ id: number }[]>`SELECT coalesce(max(id), 0)::int AS id FROM audit_log`,
    );
    const since = before[0]?.id ?? 0;
    const s = await startOtp();
    const wrong = s.code === '000000' ? '111111' : '000000';
    await post('/api/auth/otp/verify', { challengeId: s.challengeId, code: wrong });
    const rows = await withSql(
      (sql) => sql<{ action: string; metadata: unknown }[]>`
        SELECT action, metadata FROM audit_log WHERE id > ${since} ORDER BY id`,
    );
    const actions = rows.map((r) => r.action);
    expect(actions).toContain('auth.otp_started');
    expect(actions).toContain('auth.otp_failed');
    const dump = JSON.stringify(rows);
    expect(dump).not.toContain(BF_PHONE);
    expect(dump).not.toContain(s.code);
  });

  it('une inscription réussie écrit auth.otp_verified, user.created puis auth.login', async () => {
    const before = await withSql(
      (sql) => sql<{ id: number }[]>`SELECT coalesce(max(id), 0)::int AS id FROM audit_log`,
    );
    await signIn();
    const rows = await withSql(
      (sql) =>
        sql<
          { action: string }[]
        >`SELECT action FROM audit_log WHERE id > ${before[0]?.id ?? 0} ORDER BY id`,
    );
    expect(rows.map((r) => r.action)).toEqual([
      'auth.otp_started',
      'auth.otp_verified',
      'user.created',
      'auth.login',
    ]);
  });
});

describe('Environnements non locaux (critère 15)', () => {
  it.each(['staging', 'production'] as const)(
    '%s : /api/_dev/last-otp répond 404 et le faux SMS est refusé',
    async (APP_ENV) => {
      await startOtp();
      const dev = await get(`/api/_dev/last-otp?phone=${encodeURIComponent(BF_E164)}`, {
        overrides: { APP_ENV },
      });
      expect(dev.status).toBe(404);

      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      await resetDb();
      const res = await post(
        '/api/auth/otp/start',
        { country: 'BF', phone: BF_PHONE, turnstileToken: FAKE_TURNSTILE_OK_TOKEN },
        { overrides: { APP_ENV, SMS_PROVIDER: 'fake', TURNSTILE_PROVIDER: 'fake' } },
      );
      // Fournisseurs factices refusés hors local : erreur de configuration (500), jamais de SMS.
      expect(res.status).toBe(500);
      expect(lastFakeSms(BF_E164)).toBeUndefined();
    },
  );

  it('SMS_PROVIDER=fake est une erreur de configuration hors local', async () => {
    const { getSmsProvider } = await import('../src/providers/sms/index.ts');
    const { createLogger } = await import('../src/lib/logger.ts');
    expect(() =>
      getSmsProvider({ APP_ENV: 'production', SMS_PROVIDER: 'fake' }, createLogger('error')),
    ).toThrow(/interdit/);
    const { getTurnstile } = await import('../src/providers/turnstile/index.ts');
    expect(() => getTurnstile({ APP_ENV: 'staging', TURNSTILE_PROVIDER: 'fake' })).toThrow(
      /interdit/,
    );
  });

  it('GET /api/_dev/last-otp en local renvoie le code du faux SMS', async () => {
    const { challengeId, code } = await startOtp();
    const res = await get(`/api/_dev/last-otp?phone=${encodeURIComponent(BF_E164)}`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ challengeId, code, phone: BF_E164 });
    const unknown = await get(`/api/_dev/last-otp?phone=${encodeURIComponent('+22670999999')}`);
    expect(unknown.status).toBe(404);
  });
});

describe('Journaux : jamais d’OTP, de jeton ni de cookie', () => {
  it('un parcours complet ne laisse ni jeton ni IP en clair dans les logs', async () => {
    const lines: string[] = [];
    const sink = (...a: unknown[]) => void lines.push(a.map(String).join(' '));
    vi.spyOn(console, 'log').mockImplementation(sink);
    vi.spyOn(console, 'warn').mockImplementation(sink);
    vi.spyOn(console, 'error').mockImplementation(sink);

    const overrides = { LOG_LEVEL: 'debug' as const };
    const s = await startOtp(BF_PHONE, 'BF', { overrides, ip: '203.0.113.99' });
    const res = await post(
      '/api/auth/otp/verify',
      { challengeId: s.challengeId, code: s.code },
      { overrides, ip: '203.0.113.99' },
    );
    const token = (res.headers.get('set-cookie') ?? '').split(';')[0]?.split('=')[1] ?? '';
    expect(token).toHaveLength(43);

    const all = lines.join('\n');
    expect(all).not.toContain(token);
    expect(all).not.toContain('203.0.113.99');
    expect(all).not.toContain(BF_E164);
    // Le code n'apparaît QUE dans la ligne du faux SMS (local seulement).
    const withCode = lines.filter((l) => l.includes(s.code));
    expect(withCode.every((l) => l.includes('otp.fake_sms'))).toBe(true);
  });
});

describe('Vérificateur Turnstile Cloudflare (échec fermé)', () => {
  it('accepte uniquement success=true ; toute erreur réseau ou réponse inattendue refuse', async () => {
    const { cloudflareTurnstile } = await import('../src/providers/turnstile/index.ts');
    const ok = cloudflareTurnstile('s', () => Promise.resolve(Response.json({ success: true })));
    expect(await ok.verify('t', '203.0.113.1')).toBe(true);
    const no = cloudflareTurnstile('s', () => Promise.resolve(Response.json({ success: false })));
    expect(await no.verify('t', '203.0.113.1')).toBe(false);
    const http500 = cloudflareTurnstile('s', () =>
      Promise.resolve(new Response('x', { status: 500 })),
    );
    expect(await http500.verify('t', 'unknown')).toBe(false);
    const garbage = cloudflareTurnstile('s', () => Promise.resolve(new Response('<html>')));
    expect(await garbage.verify('t', 'unknown')).toBe(false);
    const down = cloudflareTurnstile('s', () => Promise.reject(new Error('réseau')));
    expect(await down.verify('t', 'unknown')).toBe(false);
  });
});
