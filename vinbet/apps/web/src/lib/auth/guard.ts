/**
 * Règles de navigation (doc 06 § 1) : sans session → `/connexion` ; `PENDING_PROFILE` →
 * `/bienvenue` (toute autre route y renvoie) ; `ACTIVE` sur `/connexion` ou `/bienvenue` → `/`.
 */
export type GuardRoute = '/connexion' | '/bienvenue' | '/';

export type GuardState =
  | { readonly status: 'loading' }
  | { readonly status: 'anonymous' }
  | { readonly status: 'authenticated'; readonly profile: 'PENDING_PROFILE' | 'ACTIVE' };

/** Pages accessibles à tous, sans session ni profil complet. */
export const PUBLIC_PATHS: readonly string[] = ['/verifier'];

function isPublicPath(pathname: string): boolean {
  return PUBLIC_PATHS.includes(pathname.replace(/\/+$/, ''));
}

/** Route vers laquelle rediriger, ou `null` si la page demandée est autorisée. */
export function redirectTarget(state: GuardState, pathname: string): GuardRoute | null {
  if (state.status === 'loading') return null;
  // Page publique de vérification des manches (L6) : aucune session requise, quel que soit l'état.
  if (isPublicPath(pathname)) return null;
  if (state.status === 'anonymous') return pathname === '/connexion' ? null : '/connexion';
  if (state.profile === 'PENDING_PROFILE') return pathname === '/bienvenue' ? null : '/bienvenue';
  return pathname === '/connexion' || pathname === '/bienvenue' ? '/' : null;
}
