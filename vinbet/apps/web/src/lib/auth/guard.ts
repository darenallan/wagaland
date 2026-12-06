/**
 * Règles de navigation (doc 06 § 1) : sans session → `/connexion` ; `PENDING_PROFILE` →
 * `/bienvenue` (toute autre route y renvoie) ; `ACTIVE` sur `/connexion` ou `/bienvenue` → `/`.
 */
export type GuardRoute = '/connexion' | '/bienvenue' | '/';

export type GuardState =
  | { readonly status: 'loading' }
  | { readonly status: 'anonymous' }
  | { readonly status: 'authenticated'; readonly profile: 'PENDING_PROFILE' | 'ACTIVE' };

/** Route vers laquelle rediriger, ou `null` si la page demandée est autorisée. */
export function redirectTarget(state: GuardState, pathname: string): GuardRoute | null {
  if (state.status === 'loading') return null;
  if (state.status === 'anonymous') return pathname === '/connexion' ? null : '/connexion';
  if (state.profile === 'PENDING_PROFILE') return pathname === '/bienvenue' ? null : '/bienvenue';
  return pathname === '/connexion' || pathname === '/bienvenue' ? '/' : null;
}
