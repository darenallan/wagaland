import { Hono, type Context } from 'hono';
import * as v from 'valibot';
import { DEPOSIT_MAX_OTP_ATTEMPTS } from '@vinbet/shared/limits';
import {
  ClientKey,
  ConfirmDepositOtpBody,
  CreateDepositBody,
  DepositId,
} from '@vinbet/shared/schemas';
import type { HonoEnv } from '../../env.ts';
import { withDb } from '../../lib/db-middleware.ts';
import { AppError } from '../../lib/errors.ts';
import { depositLimit, readLimit } from '../../lib/rate-limit.ts';
import { parseBody } from '../../lib/validate.ts';
import { ProviderError, SaspayConfigError } from '../../providers/saspay/index.ts';
import { requireActive, requireSession } from '../auth/session.ts';
import { saspayClientFor } from './client.ts';
import { createDeposit } from './create.ts';
import type { DepositDeps } from './initiate.ts';
import { loadDeposit, networkInfo, toDepositView, type DepositRow } from './model.ts';
import { getDepositOptions } from './options.ts';
import { settleDeposit } from './settle.ts';

/**
 * Dépôts du joueur (doc 05 § 3 quater). Accès `withDb` → `requireSession` → `requireActive`.
 * L'utilisateur est TOUJOURS celui de la session ; un dépôt d'un autre joueur est un `404` indiscernable d'un id inconnu.
 */

function guarded(): Hono<HonoEnv> {
  const router = new Hono<HonoEnv>();
  router.get('*', readLimit);
  router.on(['POST', 'PUT', 'PATCH', 'DELETE'], '*', depositLimit);
  router.use('*', withDb, requireSession, requireActive);
  return router;
}

/** `GET /api/deposit/options` */
export const depositOptionsRoutes = guarded();

depositOptionsRoutes.get('/options', async (c) => {
  return c.json(await getDepositOptions(c.env, c.get('logger'), c.get('auth').user.country));
});

function depositDeps(c: Context<HonoEnv>): DepositDeps {
  try {
    return {
      sql: c.get('sql'),
      env: c.env,
      log: c.get('logger'),
      client: saspayClientFor(c.env, c.get('logger')),
    };
  } catch (err) {
    if (err instanceof SaspayConfigError) {
      c.get('logger').error('deposit.provider_config_invalid', { err });
      throw new AppError('deposit_provider_unavailable');
    }
    throw err;
  }
}

/** Dépôt du joueur de la session, ou `404 deposit_not_found` (id mal formé, inconnu ou d'un autre joueur). */
async function ownDeposit(c: Context<HonoEnv>): Promise<DepositRow> {
  const id = v.safeParse(DepositId, c.req.param('id'));
  if (!id.success) throw new AppError('deposit_not_found');
  const row = await loadDeposit(c.get('sql'), id.output);
  if (row?.user_id !== c.get('auth').user.id) throw new AppError('deposit_not_found');
  return row;
}

/** `/api/deposits*` */
export const depositRoutes = guarded();

depositRoutes.post('/', async (c) => {
  const key = v.safeParse(ClientKey, c.req.header('Idempotency-Key'));
  if (!key.success) {
    throw new AppError('validation_failed', { details: { fields: ['Idempotency-Key'] } });
  }
  const body = await parseBody(c, CreateDepositBody);
  const result = await createDeposit(
    depositDeps(c),
    c.get('auth').user,
    body,
    key.output,
    c.get('requestId'),
  );
  return c.json(result.deposit, result.replayed ? 200 : 201);
});

depositRoutes.get('/:id', async (c) => {
  return c.json(toDepositView(await ownDeposit(c)));
});

depositRoutes.post('/:id/refresh', async (c) => {
  const row = await ownDeposit(c);
  // Au plus un appel SasPay par 5 s et par dépôt ; une panne de SasPay n'est JAMAIS renvoyée au joueur.
  await settleDeposit(depositDeps(c), row.id);
  const fresh = await loadDeposit(c.get('sql'), row.id);
  return c.json(toDepositView(fresh ?? row));
});

depositRoutes.post('/:id/confirm-otp', async (c) => {
  const row = await ownDeposit(c);
  const body = await parseBody(c, ConfirmDepositOtpBody);
  const deps = depositDeps(c);

  const info = row.network === null ? undefined : networkInfo(row.network);
  const applicable =
    info?.network.otpMode === 'after_push' &&
    row.status === 'PENDING' &&
    row.saspay_payment_id !== null &&
    row.otp_confirmed_at === null;
  if (!applicable || row.saspay_payment_id === null) throw new AppError('otp_not_applicable');
  if (row.otp_attempts >= DEPOSIT_MAX_OTP_ATTEMPTS) throw new AppError('otp_attempts_exceeded');

  // Le compteur est consommé AVANT l'appel : deux requêtes simultanées ne dépassent pas les essais.
  const claimed = await deps.sql`
    UPDATE deposits SET otp_attempts = otp_attempts + 1
     WHERE id = ${row.id} AND status = 'PENDING' AND otp_confirmed_at IS NULL AND otp_attempts < ${DEPOSIT_MAX_OTP_ATTEMPTS}
     RETURNING id`;
  if (claimed.length === 0) throw new AppError('otp_attempts_exceeded');

  try {
    await deps.client.confirmOtp(row.saspay_payment_id, body.otp);
  } catch (err) {
    if (err instanceof ProviderError) {
      if (err.kind === 'rejected' && err.providerCode === 'otp_confirmation_failed') {
        throw new AppError('otp_confirmation_failed');
      }
      if (err.kind === 'rejected' || err.kind === 'conflict') {
        // Réseau sans OTP, paiement plus en attente… : rien à confirmer.
        throw new AppError(
          err.httpStatus === 422 ? 'otp_confirmation_failed' : 'otp_not_applicable',
        );
      }
      // Panne de SasPay : l'essai n'est pas imputé au joueur.
      await deps.sql`UPDATE deposits SET otp_attempts = otp_attempts - 1 WHERE id = ${row.id} AND otp_attempts > 0`;
      throw new AppError('deposit_provider_unavailable');
    }
    throw err;
  }

  await deps.sql`UPDATE deposits SET otp_confirmed_at = now() WHERE id = ${row.id} AND otp_confirmed_at IS NULL`;
  // Le code accepté ne crédite RIEN : seul /verify/ le fait (doc 08 § 7).
  await settleDeposit(deps, row.id, { force: true });
  const fresh = await loadDeposit(deps.sql, row.id);
  return c.json(toDepositView(fresh ?? row));
});
