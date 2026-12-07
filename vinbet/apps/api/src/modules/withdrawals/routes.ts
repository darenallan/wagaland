import { Hono, type Context } from 'hono';
import * as v from 'valibot';
import {
  ClientKey,
  CreateWithdrawalBody,
  StartWithdrawalOtpBody,
  WithdrawalId,
} from '@vinbet/shared/schemas';
import type { HonoEnv } from '../../env.ts';
import { clientIp, hashIp } from '../../lib/client-ip.ts';
import { withDb } from '../../lib/db-middleware.ts';
import { AppError } from '../../lib/errors.ts';
import { readLimit, withdrawalLimit } from '../../lib/rate-limit.ts';
import { parseBody } from '../../lib/validate.ts';
import { getSmsProvider } from '../../providers/sms/index.ts';
import { requireActive, requireSession } from '../auth/session.ts';
import { cancelWithdrawal } from './admin.ts';
import { createWithdrawal } from './create.ts';
import {
  loadWithdrawal,
  toWithdrawalView,
  withdrawalColumns,
  type WithdrawalRow,
} from './model.ts';
import { getWithdrawalOptions } from './options.ts';
import { startWithdrawalOtp } from './step-up.ts';

/**
 * Retraits du joueur (doc 05 § 3 quinquies). Accès `withDb` → `requireSession` → `requireActive`. Aucune route
 * n'accepte de bénéficiaire (DF-23). L'utilisateur est TOUJOURS celui de la session ; le retrait d'un autre joueur
 * est un `404` indiscernable d'un identifiant inconnu. Aucune route n'appelle le relais : l'envoi passe par la file.
 */
function guarded(): Hono<HonoEnv> {
  const router = new Hono<HonoEnv>();
  router.get('*', readLimit);
  router.on(['POST', 'PUT', 'PATCH', 'DELETE'], '*', withdrawalLimit);
  router.use('*', withDb, requireSession, requireActive);
  return router;
}

/** `GET /api/withdrawal/options` */
export const withdrawalOptionsRoutes = guarded();

withdrawalOptionsRoutes.get('/options', async (c) => {
  return c.json(
    await getWithdrawalOptions(c.env, c.get('sql'), c.get('logger'), c.get('auth').user),
  );
});

async function ownWithdrawal(c: Context<HonoEnv>): Promise<WithdrawalRow> {
  const id = v.safeParse(WithdrawalId, c.req.param('id'));
  if (!id.success) throw new AppError('withdrawal_not_found');
  const row = await loadWithdrawal(c.get('sql'), id.output);
  if (row?.user_id !== c.get('auth').user.id) throw new AppError('withdrawal_not_found');
  return row;
}

/** `/api/withdrawals*` */
export const withdrawalRoutes = guarded();

withdrawalRoutes.post('/otp', async (c) => {
  const log = c.get('logger');
  const body = await parseBody(c, StartWithdrawalOtpBody);
  const result = await startWithdrawalOtp({
    sql: c.get('sql'),
    env: c.env,
    sms: getSmsProvider(c.env, log),
    log,
    user: c.get('auth').user,
    body,
    ipHash: await hashIp(c.env.OTP_PEPPER, clientIp(c)),
    requestId: c.get('requestId'),
  });
  return c.json(result);
});

withdrawalRoutes.post('/', async (c) => {
  const key = v.safeParse(ClientKey, c.req.header('Idempotency-Key'));
  if (!key.success) {
    throw new AppError('validation_failed', { details: { fields: ['Idempotency-Key'] } });
  }
  const body = await parseBody(c, CreateWithdrawalBody);
  const result = await createWithdrawal(
    { sql: c.get('sql'), env: c.env, log: c.get('logger') },
    c.get('auth').user,
    body,
    key.output,
    c.get('requestId'),
  );
  return c.json(result.withdrawal, result.replayed ? 200 : 201);
});

withdrawalRoutes.get('/', async (c) => {
  const rows = await c.get('sql')<WithdrawalRow[]>`
    SELECT ${withdrawalColumns(c.get('sql'))} FROM withdrawals
     WHERE user_id = ${c.get('auth').user.id}
     ORDER BY created_at DESC, id DESC LIMIT 20`;
  return c.json({ items: rows.map(toWithdrawalView), nextCursor: null });
});

withdrawalRoutes.get('/:id', async (c) => {
  return c.json(toWithdrawalView(await ownWithdrawal(c)));
});

withdrawalRoutes.post('/:id/cancel', async (c) => {
  const row = await ownWithdrawal(c);
  await cancelWithdrawal(c.get('sql'), row.user_id, row.id, c.get('requestId'));
  const fresh = await loadWithdrawal(c.get('sql'), row.id);
  return c.json(toWithdrawalView(fresh ?? row));
});
