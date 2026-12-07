import { Hono } from 'hono';
import type { HonoEnv } from '../env.ts';
import { closeSql, createSql } from '../lib/db.ts';
import { AppError } from '../lib/errors.ts';
import { clearFakeSmsOutbox, lastFakeSms } from '../providers/sms/fake.ts';
import { resetAuthData } from './reset.ts';

/**
 * Routes réservées à `APP_ENV=local` (doc 14 § 1). Ce module n'est JAMAIS chargé ailleurs :
 * `app.ts` l'importe dynamiquement, après avoir vérifié `APP_ENV`.
 * Les lots suivants y ajoutent par exemple `GET /api/_dev/last-otp` (L1).
 */
export const devRoutes = new Hono<HonoEnv>();

// Les erreurs remontent au gestionnaire global (format d'erreur unique).
devRoutes.onError((err) => {
  throw err;
});

devRoutes.get('/ping', (c) => c.json({ pong: true, env: c.env.APP_ENV }));

/**
 * `GET /api/_dev/last-otp?phone=+226…` — dernier SMS fictif envoyé à ce numéro (doc 05 § 3).
 * `POST /api/_dev/otp-reset` — supprime les défis OTP (tests E2E : les délais progressifs imposent
 * sinon d'attendre entre deux connexions du même numéro).
 * `POST /api/_dev/auth-reset` — vide sessions et défis et « retire » les comptes (libère leur numéro ;
 * ni les comptes ni le grand livre ne se suppriment, DF-30). Le journal d'audit est conservé.
 */
devRoutes.get('/last-otp', (c) => {
  const phone = c.req.query('phone') ?? '';
  const sms = lastFakeSms(phone);
  if (!sms) throw new AppError('not_found');
  const code = /([0-9]{6})/.exec(sms.text)?.[1];
  if (!code) throw new AppError('not_found');
  return c.json({ challengeId: sms.reference, code, phone: sms.to });
});

devRoutes.post('/otp-reset', async (c) => {
  const sql = createSql(c.env);
  try {
    await sql`
      DELETE FROM otp_challenges o
       WHERE NOT EXISTS (SELECT 1 FROM withdrawals w WHERE w.otp_challenge_id = o.id)`;
    clearFakeSmsOutbox();
    return c.body(null, 204);
  } finally {
    c.executionCtx.waitUntil(closeSql(sql));
  }
});

devRoutes.post('/auth-reset', async (c) => {
  const sql = createSql(c.env);
  try {
    await resetAuthData(sql);
    clearFakeSmsOutbox();
    return c.body(null, 204);
  } finally {
    c.executionCtx.waitUntil(closeSql(sql));
  }
});
