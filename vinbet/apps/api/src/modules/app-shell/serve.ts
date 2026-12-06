import type { Context } from 'hono';
import type { HonoEnv } from '../../env.ts';
import { AppError } from '../../lib/errors.ts';
import { applySecurityHeaders } from '../../lib/security-headers.ts';
import { resolveTheme } from '../../lib/theme.ts';

/**
 * Sert la PWA (assets statiques) pour tout chemin hors `/api/*`.
 *
 * Pour les pages HTML : attribution du thème A/B côté serveur (DF-34) via l'attribut
 * `<html data-theme data-theme-server>` et le cookie `vb_theme`, UNIQUEMENT si le visiteur a donné son
 * consentement (cookie `vb_consent=granted`) ; ; `Vary: Cookie` ; pas de cache
 * partagé. Les autres fichiers (service worker, manifeste…) passent tels quels, avec les
 * en-têtes de sécurité de base.
 */
export async function serveApp(c: Context<HonoEnv>): Promise<Response> {
  const method = c.req.method;
  if (method !== 'GET' && method !== 'HEAD') throw new AppError('method_not_allowed');

  const upstream = await c.env.ASSETS.fetch(c.req.raw);
  const isHtml = (upstream.headers.get('content-type') ?? '').toLowerCase().startsWith('text/html');

  if (!isHtml) {
    const passthrough = new Response(upstream.body, upstream);
    passthrough.headers.set('X-Content-Type-Options', 'nosniff');
    return passthrough;
  }

  const url = new URL(c.req.url);
  const decision = resolveTheme({
    cookieHeader: c.req.header('Cookie') ?? null,
    abEnabled: c.env.THEME_AB !== 'off',
    secure: url.protocol === 'https:',
  });

  const rewritten = new HTMLRewriter()
    .on('html', {
      element(el) {
        el.setAttribute('data-theme', decision.theme);
        // Sans consentement, pas d'attribut serveur : le script client reste en « hors expérience ».
        if (decision.inExperiment) el.setAttribute('data-theme-server', '');
      },
    })
    .transform(upstream);

  const res = new Response(rewritten.body, upstream);
  applySecurityHeaders(res.headers, 'html');
  res.headers.set('Cache-Control', 'no-cache');
  res.headers.append('Vary', 'Cookie');
  if (decision.setCookie !== null) res.headers.append('Set-Cookie', decision.setCookie);
  return res;
}
