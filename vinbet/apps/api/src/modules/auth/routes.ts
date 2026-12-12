import { Hono } from 'hono';
import { defaultCountryFor } from '@vinbet/shared/countries';
import { validatePhone } from '@vinbet/shared/phone';
import { OtpStartBody, OtpVerifyBody } from '@vinbet/shared/schemas';
import type { HonoEnv } from '../../env.ts';
import { clientIp, hashIp } from '../../lib/client-ip.ts';
import { withDb } from '../../lib/db-middleware.ts';
import { AppError } from '../../lib/errors.ts';
import { authLimit, readLimit } from '../../lib/rate-limit.ts';
import { parseBody } from '../../lib/validate.ts';
import { getSmsProvider } from '../../providers/sms/index.ts';
import { getTurnstile } from '../../providers/turnstile/index.ts';
import { writeAudit } from '../audit/audit.ts';
import { startOtp, verifyOtp } from './service.ts';
import { clearedSessionCookie, readToken, revokeByToken, sessionCookie } from './session.ts';

export const authRoutes = new Hono<HonoEnv>();

/** `GET /api/auth/preselect` — pays à présélectionner d'après `request.cf.country` (doc 03 § 3). */
authRoutes.get('/preselect', readLimit, (c) => {
  const cf = (c.req.raw as unknown as { cf?: { country?: unknown } }).cf;
  const country = defaultCountryFor(typeof cf?.country === 'string' ? cf.country : null);
  return c.json({ country });
});

/**
 * `POST /api/auth/otp/start`. Ordre invariant (doc 06 § 3) : corps → numéro → Turnstile → délais
 * progressifs → écriture → SMS. Aucun SMS ni écriture si l'une des premières étapes échoue.
 */
authRoutes.post('/otp/start', authLimit, withDb, async (c) => {
  const body = await parseBody(c, OtpStartBody);

  const phone = validatePhone(body.country, body.phone);
  if (!phone.ok) {
    throw new AppError(phone.code, phone.hint ? { details: { hint: phone.hint } } : {});
  }

  const ip = clientIp(c);
  const turnstile = getTurnstile(c.env);
  if (!(await turnstile.verify(body.turnstileToken, ip))) throw new AppError('turnstile_failed');

  const log = c.get('logger');
  const result = await startOtp({
    sql: c.get('sql'),
    sms: getSmsProvider(c.env, log),
    log,
    pepper: c.env.OTP_PEPPER,
    phone: phone.e164,
    country: phone.country,
    ipHash: await hashIp(c.env.OTP_PEPPER, ip),
    requestId: c.get('requestId'),
  });
  return c.json(result);
});

/** `POST /api/auth/otp/verify`. */
authRoutes.post('/otp/verify', authLimit, withDb, async (c) => {
  const body = await parseBody(c, OtpVerifyBody);
  const ip = clientIp(c);
  const outcome = await verifyOtp({
    sql: c.get('sql'),
    log: c.get('logger'),
    pepper: c.env.OTP_PEPPER,
    requestId: c.get('requestId'),
    challengeId: body.challengeId,
    code: body.code,
    ipHash: await hashIp(c.env.OTP_PEPPER, ip),
    userAgent: c.req.header('user-agent') ?? null,
    previousToken: readToken(c),
  });
  c.header(
    'Set-Cookie',
    sessionCookie(c.env, outcome.session.token, outcome.session.maxAgeSeconds),
  );
  return c.json({ user: outcome.user, isNewUser: outcome.isNewUser });
});

/** `POST /api/auth/logout` — idempotent : sans session valide, répond quand même 204. */
authRoutes.post('/logout', authLimit, withDb, async (c) => {
  const token = readToken(c);
  if (token !== null) {
    const revoked = await revokeByToken(c.get('sql'), token, 'logout');
    if (revoked !== null) {
      await writeAudit(c.get('sql'), {
        actorType: 'user',
        action: 'auth.logout',
        subjectType: 'session',
        subjectId: revoked,
        requestId: c.get('requestId'),
      });
    }
  }
  c.header('Set-Cookie', clearedSessionCookie(c.env));
  return c.body(null, 204);
});
