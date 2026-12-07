/**
 * Paramètre `redirect` de `/connexion` (doc 11 § 2 quater) : UNIQUEMENT un chemin interne de suivi de dépôt,
 * jamais une URL externe ni un autre chemin (pas de redirection ouverte).
 */
const ALLOWED = /^\/caisse\/depot\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function safeRedirectPath(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  return ALLOWED.test(raw) ? raw : null;
}

/** Identifiant du dépôt d'un chemin déjà validé par `safeRedirectPath`. */
export function depositIdOf(path: string): string | null {
  return safeRedirectPath(path) === null ? null : (path.split('/').pop() ?? null);
}
