import { Hono, type Context } from 'hono';
import { createMiddleware } from 'hono/factory';
import { HTTPException } from 'hono/http-exception';
import type { HonoEnv } from './env.ts';
import { AppError, internalErrorBody } from './lib/errors.ts';
import { createLogger, type Logger } from './lib/logger.ts';
import { originCheck } from './lib/origin-check.ts';
import { requestId } from './lib/request-id.ts';
import { apiSecurityHeaders } from './lib/security-headers.ts';
import { serveApp } from './modules/app-shell/serve.ts';
import { authRoutes } from './modules/auth/routes.ts';
import { catalogRoutes } from './modules/catalog/routes.ts';
import { depositOptionsRoutes, depositRoutes } from './modules/deposits/routes.ts';
import { webhookRoutes } from './modules/deposits/webhook.ts';
import { withdrawalOptionsRoutes, withdrawalRoutes } from './modules/withdrawals/routes.ts';
import { instantRoutes, seedRoutes } from './games/instant-routes.ts';
import { gameRoutes } from './games/routes.ts';
import { healthRoutes } from './modules/health/routes.ts';
import { meRoutes } from './modules/me/routes.ts';
import { LedgerError, toAppError } from './modules/wallet/errors.ts';
import { walletRoutes } from './modules/wallet/routes.ts';

/**
 * Construction de l'application Hono et middlewares globaux.
 * Ordre : identifiant de requête → journal d'accès → (sur /api) en-têtes de sécurité,
 * `no-store`, contrôle d'origine → routes.
 */
export function createApp(): Hono<HonoEnv> {
  const app = new Hono<HonoEnv>();

  app.use('*', requestId);

  app.use(
    '*',
    createMiddleware<HonoEnv>(async (c, next) => {
      const started = Date.now();
      const log = createLogger(c.env.LOG_LEVEL, {
        requestId: c.get('requestId'),
        route: c.req.path,
        method: c.req.method,
      });
      c.set('logger', log);
      await next();
      const status = c.res.status;
      const fields = { status, durationMs: Date.now() - started };
      if (status >= 500) log.error('request', fields);
      else log.info('request', fields);
    }),
  );

  app.use('/api/*', apiSecurityHeaders);
  app.use('/api/*', originCheck);

  // Routes de développement : montées SEULEMENT si APP_ENV=local, module jamais chargé sinon.
  app.all('/api/_dev/*', async (c) => {
    if (c.env.APP_ENV !== 'local') throw new AppError('not_found');
    const { devRoutes } = await import('./dev/index.ts');
    const url = new URL(c.req.url);
    url.pathname = url.pathname.replace(/^\/api\/_dev/, '') || '/';
    return devRoutes.fetch(new Request(url, c.req.raw), c.env, c.executionCtx);
  });

  app.route('/api/health', healthRoutes);
  app.route('/api/auth', authRoutes);
  app.route('/api/me', meRoutes);
  app.route('/api/games', gameRoutes);
  app.route('/api/games', instantRoutes);
  app.route('/api/seeds', seedRoutes);
  app.route('/api/games', catalogRoutes);
  app.route('/api/wallet', walletRoutes);
  app.route('/api/deposit', depositOptionsRoutes);
  app.route('/api/deposits', depositRoutes);
  app.route('/api/withdrawal', withdrawalOptionsRoutes);
  app.route('/api/withdrawals', withdrawalRoutes);
  app.route('/api/webhooks', webhookRoutes);

  // Tout autre chemin /api/* : 404 au format d'erreur unique.
  app.all('/api/*', () => {
    throw new AppError('not_found');
  });

  // Le reste : la PWA.
  app.all('*', serveApp);

  app.onError(handleError);

  return app;
}

/** Gestionnaire d'erreurs global (exporté pour les tests) : format d'erreur unique, jamais de détail interne. */
export function handleError(error: Error, c: Context<HonoEnv>): Response {
  let err = error;
  // Erreurs du grand livre : refus de débit et conflit d'idempotence sont des réponses normales ;
  // `invalid_entry` (erreur de programmation) reste une 500 générique, journalisée plus bas.
  const mapped = err instanceof LedgerError ? toAppError(err) : null;
  if (mapped) err = mapped;
  if (err instanceof AppError) {
    const headers: Record<string, string> = {};
    if (err.code === 'rate_limited') headers['Retry-After'] = '60';
    return c.json(err.toBody(), err.status as 400, headers);
  }
  if (err instanceof HTTPException) {
    // Corps JSON mal formé, etc. : 400 générique, sans détail.
    const code = err.status === 404 ? 'not_found' : 'validation_failed';
    return c.json(new AppError(code).toBody(), err.status as 400);
  }
  // Le logger peut manquer si l'erreur survient avant le middleware de journal.
  const log = (c.get('logger') as Logger | undefined) ?? createLogger(c.env.LOG_LEVEL);
  log.error('unhandled_error', { err });
  return c.json(internalErrorBody(), 500);
}
