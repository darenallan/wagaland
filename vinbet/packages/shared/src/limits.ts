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

/* ------------------------------ Retraits (doc 08 § 16, L5) ------------------------------ */

/** Retrait minimum, en XOF entiers (décision W-1, 7/12/2026). */
export const WITHDRAWAL_MIN_XOF = 2_000;
/** Retrait maximum par retrait (suit le palier SasPay de 500 000). */
export const WITHDRAWAL_MAX_XOF = 500_000;
/** Total retiré par joueur et par jour UTC. */
export const WITHDRAWAL_MAX_PER_DAY_XOF = 1_000_000;
/** Retraits ouverts (ni PAID, ni FAILED, ni REJECTED, ni CANCELLED, ni REVIEW) simultanés par joueur. */
export const WITHDRAWAL_MAX_OPEN = 2;
/** Demandes de retrait par heure et par joueur. */
export const WITHDRAWAL_MAX_PER_HOUR = 5;
/** Validité d'un ordre signé envoyé au relais, en secondes (le Worker re-signe à chaque tentative). */
export const PAYOUT_ORDER_TTL_SECONDS = 120;
/** Tentatives d'envoi par la file avant `UNKNOWN`, et délais entre elles (secondes). */
export const WITHDRAWAL_SEND_RETRY_DELAYS_SECONDS = [10, 30, 120, 300, 600, 1800] as const;
/** Au-delà de cette durée d'incertitude, un retrait passe en `REVIEW` (heures). */
export const WITHDRAWAL_UNKNOWN_MAX_HOURS = 24;
/** Intervalle entre deux reprises d'un retrait `UNKNOWN` (minutes). */
export const WITHDRAWAL_UNKNOWN_RETRY_MINUTES = 30;
/** Un retrait `HELD` depuis plus longtemps déclenche une alerte (heures). */
export const WITHDRAWAL_STALE_HELD_HOURS = 72;
/** Longueur du code de confirmation de retrait (step-up). */
export const WITHDRAWAL_CODE_PATTERN = /^[0-9]{6}$/;
