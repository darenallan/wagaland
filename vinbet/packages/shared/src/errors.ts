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
  // Authentification (L1) — doc 05 § 4
  country_not_supported: { status: 422, message: "Ce pays n'est pas pris en charge." },
  phone_invalid: { status: 422, message: "Ce numéro n'est pas valide." },
  phone_not_mobile: { status: 422, message: 'Veuillez saisir un numéro de téléphone mobile.' },
  turnstile_failed: { status: 403, message: 'La vérification de sécurité a échoué. Réessayez.' },
  otp_resend_too_soon: {
    status: 429,
    message: 'Veuillez patienter avant de demander un nouveau code.',
  },
  otp_rate_limited: { status: 429, message: 'Trop de demandes de code. Réessayez plus tard.' },
  otp_invalid: { status: 422, message: 'Code incorrect.' },
  otp_expired: { status: 422, message: 'Ce code a expiré. Demandez-en un nouveau.' },
  otp_locked: { status: 429, message: "Trop d'essais. Demandez un nouveau code." },
  sms_unavailable: {
    status: 503,
    message: "Impossible d'envoyer le SMS pour le moment. Réessayez.",
  },
  profile_incomplete: { status: 403, message: 'Complétez votre profil pour continuer.' },
  profile_already_completed: { status: 409, message: 'Votre profil est déjà complété.' },
  account_suspended: { status: 403, message: 'Ce compte est suspendu.' },
  // Grand livre (L3) — doc 05 § 4
  insufficient_funds: { status: 422, message: 'Solde insuffisant.' },
  idempotency_conflict: {
    status: 409,
    message: 'Cette opération a déjà été enregistrée avec d’autres paramètres.',
  },
  // Dépôts SasPay (L4) — doc 05 § 4
  amount_out_of_range: {
    status: 422,
    message: 'Le montant est en dehors des limites autorisées.',
  },
  network_unavailable: { status: 422, message: "Ce moyen de paiement n'est pas disponible." },
  prepayment_otp_required: {
    status: 422,
    message: 'Saisissez le code de paiement de votre opérateur.',
  },
  deposit_rejected: {
    status: 422,
    message: 'Le paiement a été refusé. Vérifiez votre numéro et réessayez.',
  },
  deposit_provider_unavailable: {
    status: 503,
    message: 'Le paiement est indisponible pour le moment. Réessayez.',
  },
  too_many_open_deposits: {
    status: 409,
    message: 'Vous avez déjà des dépôts en attente. Attendez leur résultat.',
  },
  deposit_not_found: { status: 404, message: 'Dépôt introuvable.' },
  otp_not_applicable: { status: 409, message: "Aucun code n'est attendu pour ce dépôt." },
  otp_attempts_exceeded: {
    status: 409,
    message: 'Trop d’essais pour ce dépôt. Faites un nouveau dépôt.',
  },
  otp_confirmation_failed: { status: 422, message: 'Code incorrect ou expiré.' },
  // Retraits (L5) — doc 05 § 4
  too_many_open_withdrawals: {
    status: 409,
    message: 'Vous avez déjà des retraits en cours. Attendez leur résultat.',
  },
  withdrawal_not_found: { status: 404, message: 'Retrait introuvable.' },
  withdrawal_not_cancellable: { status: 409, message: 'Ce retrait ne peut plus être annulé.' },
  withdrawals_paused: {
    status: 503,
    message: 'Les retraits sont momentanément suspendus. Réessayez plus tard.',
  },
  // Jeux (L6) — doc 05 § 4
  bet_out_of_range: { status: 422, message: 'La mise est en dehors des limites autorisées.' },
  round_closed: { status: 409, message: 'Les mises sont fermées pour cette manche.' },
  already_bet: { status: 409, message: 'Vous avez déjà parié sur cette manche.' },
  too_late: { status: 409, message: "Trop tard : la fusée s'est envolée." },
  game_unavailable: { status: 409, message: 'Ce jeu est momentanément indisponible.' },
  round_not_found: { status: 404, message: 'Manche introuvable.' },
  // Jeux instantanés (L7) — doc 05 § 4
  bet_not_found: { status: 404, message: 'Partie introuvable.' },
  bet_closed: { status: 409, message: 'Cette partie est terminée.' },
  bet_in_progress: {
    status: 409,
    message: 'Vous avez une partie en cours dans ce jeu. Terminez-la d’abord.',
  },
  cashout_unavailable: {
    status: 409,
    message: 'Révélez au moins une case avant d’encaisser.',
  },
  seed_in_use: {
    status: 409,
    message: 'Terminez votre partie en cours avant de changer de graine.',
  },
  webhook_signature_invalid: { status: 401, message: 'Requête non authentifiée.' },
  payload_too_large: { status: 413, message: 'Requête trop volumineuse.' },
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
