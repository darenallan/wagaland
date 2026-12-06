import { createMiddleware } from 'hono/factory';
import type { HonoEnv } from '../env.ts';

/**
 * En-têtes de sécurité de base (doc 14 / L0).
 *
 * - `/api/*` : réponses JSON uniquement → CSP la plus stricte possible (`default-src 'none'`).
 * - Pages HTML : la liste des sources de script (hash du script d'amorçage de SvelteKit) est dans
 *   la balise <meta> CSP générée par le build du front (`kit.csp`, mode `hash`) ; l'en-tête ci-dessous
 *   fixe tout ce qu'une balise <meta> ne peut PAS exprimer (`frame-ancestors`) et verrouille le reste.
 *   Les deux politiques s'additionnent (la plus stricte l'emporte).
 */

const COMMON: Record<string, string> = {
  // 2 ans ; pas de `preload` tant que le domaine n'est pas arrêté (doc 14 § 10, I-01).
  'Strict-Transport-Security': 'max-age=63072000; includeSubDomains',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  'Cross-Origin-Opener-Policy': 'same-origin',
};

export const API_CSP =
  "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

export const HTML_CSP =
  "frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self'";

export type SecurityProfile = 'api' | 'html';

export function applySecurityHeaders(headers: Headers, profile: SecurityProfile): void {
  for (const [name, value] of Object.entries(COMMON)) headers.set(name, value);
  headers.set('Content-Security-Policy', profile === 'api' ? API_CSP : HTML_CSP);
  if (profile === 'api') headers.set('Cross-Origin-Resource-Policy', 'same-origin');
}

/** Pose les en-têtes sur toute réponse de `/api/*` (y compris les erreurs). */
export const apiSecurityHeaders = createMiddleware<HonoEnv>(async (c, next) => {
  await next();
  applySecurityHeaders(c.res.headers, 'api');
  // Jamais de cache par défaut sur l'API (DF-32) ; une route peut déroger explicitement.
  if (!c.res.headers.has('Cache-Control')) c.res.headers.set('Cache-Control', 'no-store');
});
