/**
 * Limites métier des dépôts (doc 08 § 1). Ce sont des PARAMÈTRES de l'application : les changer ne
 * demande pas de migration (la base ne garde que la borne technique de 10⁹, doc 04 § 2 quater).
 */

/** Dépôt minimum, en XOF entiers (porteur du projet, 7/12/2026). */
export const DEPOSIT_MIN_XOF = 2_000;
/** Dépôt maximum par dépôt, en XOF entiers (porteur du projet, 7/12/2026). */
export const DEPOSIT_MAX_XOF = 1_000_000;

/** Attente maximale d'un dépôt `PENDING` avant `EXPIRED` (doc 08 § 1, D-4). */
export const DEPOSIT_PENDING_TTL_MINUTES = 60;
/** Un dépôt `EXPIRED` reste revérifié (crédit tardif possible) pendant ce délai. */
export const DEPOSIT_EXPIRED_RECHECK_DAYS = 7;
/** Dépôts ouverts (`INITIATING` + `PENDING`) simultanés par joueur (D-5). */
export const DEPOSIT_MAX_OPEN = 3;
/** Créations de dépôt par heure et par joueur (D-5). */
export const DEPOSIT_MAX_PER_HOUR_PER_USER = 10;
/** Créations de dépôt par heure et par numéro débité, tous joueurs confondus (D-1). */
export const DEPOSIT_MAX_PER_HOUR_PER_PAYER = 5;
/** Essais de confirmation OTP (réseaux `after_push`) par dépôt. */
export const DEPOSIT_MAX_OTP_ATTEMPTS = 3;
/** Intervalle minimal entre deux appels `/verify/` pour un même dépôt, en secondes. */
export const DEPOSIT_VERIFY_MIN_INTERVAL_SECONDS = 5;

/** Bornes du code OTP de paiement (pré-paiement et confirmation) : 4 à 8 chiffres. */
export const PAYMENT_OTP_PATTERN = /^[0-9]{4,8}$/;
