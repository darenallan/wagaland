/**
 * Catalogue des codes d'erreur de l'API (doc 02 § 5).
 *
 * Les codes sont stables, en anglais `snake_case`, et testables. Les messages sont
 * en français, affichables tels quels à l'utilisateur, sans détail technique.
 * Chaque lot AJOUTE ses codes ici ; on ne renomme jamais un code existant.
 */

export const ERROR_DEFINITIONS = {
  // Transverse (L0)
  validation_failed: { status: 400, message: 'Les informations envoyées sont invalides.' },
  unauthenticated: { status: 401, message: 'Veuillez vous connecter pour continuer.' },
  forbidden: { status: 403, message: "Vous n'avez pas accès à cette ressource." },
  origin_forbidden: { status: 403, message: 'Cette requête provient d’une origine non autorisée.' },
  not_found: { status: 404, message: 'Ressource introuvable.' },
  method_not_allowed: { status: 405, message: "Cette méthode n'est pas autorisée." },
  conflict: { status: 409, message: "L'état actuel ne permet pas cette opération." },
  business_rule_violated: { status: 422, message: "Cette opération n'est pas possible." },
  rate_limited: { status: 429, message: 'Trop de tentatives. Réessayez dans un instant.' },
  internal_error: { status: 500, message: 'Une erreur est survenue. Réessayez plus tard.' },
  service_unavailable: { status: 503, message: 'Service momentanément indisponible.' },
} as const satisfies Record<string, { status: number; message: string }>;

export type ErrorCode = keyof typeof ERROR_DEFINITIONS;

export type ErrorStatus = (typeof ERROR_DEFINITIONS)[ErrorCode]['status'];

/** Corps JSON d'une erreur : format unique (doc 02 § 5). */
export interface ApiErrorBody {
  readonly error: {
    readonly code: ErrorCode;
    readonly message: string;
    readonly details?: Readonly<Record<string, unknown>>;
  };
}

export function isErrorCode(value: unknown): value is ErrorCode {
  return typeof value === 'string' && Object.hasOwn(ERROR_DEFINITIONS, value);
}
