import { Hono } from 'hono';
import { ProfileBody } from '@vinbet/shared/schemas';
import type { HonoEnv } from '../../env.ts';
import { withDb } from '../../lib/db-middleware.ts';
import { AppError } from '../../lib/errors.ts';
import { authLimit, readLimit } from '../../lib/rate-limit.ts';
import { parseBody } from '../../lib/validate.ts';
import { writeAudit } from '../audit/audit.ts';
import { requireSession } from '../auth/session.ts';

export const meRoutes = new Hono<HonoEnv>();

/** `GET /api/me` — autorisé à tout compte non suspendu, y compris `PENDING_PROFILE`. */
meRoutes.get('/', readLimit, withDb, requireSession, (c) => c.json(c.get('auth').user));

/** `PATCH /api/me` — complète le profil (prénom + nom) ; réservé à `PENDING_PROFILE`. */
meRoutes.patch('/', authLimit, withDb, requireSession, async (c) => {
  const auth = c.get('auth');
  const body = await parseBody(c, ProfileBody);
  if (auth.user.status !== 'PENDING_PROFILE') throw new AppError('profile_already_completed');

  const sql = c.get('sql');
  const rows = await sql<{ first_name: string; last_name: string }[]>`
    UPDATE users SET first_name = ${body.firstName}, last_name = ${body.lastName}, status = 'ACTIVE'
     WHERE id = ${auth.user.id} AND status = 'PENDING_PROFILE'
     RETURNING first_name, last_name`;
  const row = rows[0];
  // Une requête concurrente a déjà complété le profil.
  if (!row) throw new AppError('profile_already_completed');

  await writeAudit(sql, {
    actorType: 'user',
    actorId: auth.user.id,
    action: 'user.profile_completed',
    subjectType: 'user',
    subjectId: auth.user.id,
    requestId: c.get('requestId'),
  });
  return c.json({
    ...auth.user,
    firstName: row.first_name,
    lastName: row.last_name,
    status: 'ACTIVE' as const,
  });
});
