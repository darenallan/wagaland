import type { Xof } from '@vinbet/shared/money';

/**
 * Contrat de l'adaptateur SasPay (doc 08 § 5). Le reste du code ne connaît que cette interface et
 * des entiers XOF : jamais de chaîne décimale, jamais le format brut de SasPay.
 */

/** Statut d'un paiement ; `UNKNOWN` = valeur inconnue de nous (traitée comme PENDING, jamais créditée). */
export type PaymentStatus = 'PENDING' | 'SUCCESS' | 'FAILED' | 'CANCELLED' | 'UNKNOWN';

export type ProviderErrorKind =
  /** 4xx métier : refus définitif (invalid_method, prepayment_otp_missing, otp_confirmation_failed…). */
  | 'rejected'
  /** 409 : même clé d'idempotence avec un autre corps, ou premier appel encore en cours. */
  | 'conflict'
  /** 401/403 : clé invalide ou scope insuffisant (alerte de configuration). */
  | 'auth'
  | 'rate_limited'
  /** 5xx ou connexion impossible. */
  | 'unavailable'
  /** Délai dépassé : résultat INCERTAIN (SasPay a peut-être traité la demande). */
  | 'timeout'
  /** 2xx mais réponse inexploitable. */
  | 'invalid_response';

export class ProviderError extends Error {
  readonly kind: ProviderErrorKind;
  readonly httpStatus: number | undefined;
  /** Code d'erreur SasPay (`prepayment_otp_missing`…), jamais un message libre. */
  readonly providerCode: string | undefined;

  constructor(
    kind: ProviderErrorKind,
    options: { httpStatus?: number; providerCode?: string } = {},
  ) {
    super(`saspay:${kind}`);
    this.name = 'ProviderError';
    this.kind = kind;
    this.httpStatus = options.httpStatus;
    this.providerCode = options.providerCode;
  }
}

export interface ProviderNetwork {
  readonly code: string;
  readonly isActive: boolean;
}

/**
 * Palier de frais d'un payout (`payout.tiers` de `my-rates`) : pourcentage en millièmes de pour cent
 * (`"1.800"` → 1800), montants en XOF entiers. Sert UNIQUEMENT à l'estimation affichée (« environ »).
 */
export interface PayoutFeeTier {
  readonly minAmount: Xof;
  readonly maxAmount: Xof | null;
  readonly percentMilli: number;
  readonly fixed: Xof;
  readonly floor: Xof | null;
  readonly cap: Xof | null;
}

/** Une ligne de `GET /pricing/my-rates/` réduite à ce dont nous avons besoin (dépôt et retrait). */
export interface ProviderRate {
  readonly countryCode: string;
  readonly networkCode: string;
  readonly payinAvailable: boolean;
  readonly otpRequired: boolean;
  readonly otpInstructions: string | null;
  /** Bornes (XOF entiers) de l'ensemble des paliers de dépôt ; `null` si aucun palier exploitable. */
  readonly minAmount: Xof | null;
  readonly maxAmount: Xof | null;
  /** Retrait possible sur ce réseau (L5) ; `false` si `payout` est absent. */
  readonly payoutAvailable: boolean;
  readonly payoutTiers: readonly PayoutFeeTier[];
}

export interface InitPaymentInput {
  /** Notre identifiant de dépôt : devient l'`Idempotency-Key` (doc 08 § 5.1). */
  readonly depositId: string;
  readonly amount: Xof;
  readonly country: string;
  readonly network: string;
  readonly phone: string;
  readonly firstName: string;
  readonly lastName: string;
  readonly email: string;
  readonly returnUrl: string;
  /** OTP de pré-paiement : jamais stocké, jamais journalisé. */
  readonly otp?: string;
}

export interface InitPaymentResult {
  readonly paymentId: string;
  readonly status: PaymentStatus;
  /** `null` = push sur le téléphone ; sinon il faut rediriger le joueur. */
  readonly checkoutUrl: string | null;
}

export interface VerifiedPayment {
  readonly id: string;
  readonly status: PaymentStatus;
  readonly flowDirection: string | null;
  readonly currency: string | null;
  /** `null` = absent ou non entier (anomalie, doc 08 § 7). */
  readonly requestedAmount: Xof | null;
  readonly netAmount: Xof | null;
  readonly debitedAmount: Xof | null;
  readonly externalReference: string | null;
}

export interface CheckoutSessionInput {
  readonly depositId: string;
  readonly amount: Xof;
  readonly country: string;
  readonly email: string;
  readonly name: string;
  readonly returnUrl: string;
  readonly expiresAt: Date;
}

export interface CheckoutSession {
  readonly sessionId: string;
  readonly checkoutUrl: string;
}

export interface CheckoutStatus {
  readonly status: string;
  readonly transactionId: string | null;
  readonly transactionStatus: PaymentStatus | null;
}

export interface ProviderTransaction {
  readonly id: string;
  readonly status: PaymentStatus;
  readonly flowDirection: string | null;
  readonly currency: string | null;
  readonly requestedAmount: Xof | null;
  readonly netAmount: Xof | null;
  readonly createdAt: string | null;
}

export interface SaspayClient {
  listNetworks(): Promise<ProviderNetwork[]>;
  getMyRates(): Promise<ProviderRate[]>;
  initPayment(input: InitPaymentInput): Promise<InitPaymentResult>;
  verifyPayment(paymentId: string): Promise<VerifiedPayment>;
  confirmOtp(paymentId: string, otp: string): Promise<void>;
  createCheckoutSession(input: CheckoutSessionInput): Promise<CheckoutSession>;
  checkoutStatus(sessionId: string): Promise<CheckoutStatus>;
  /** Transactions INBOUND créées depuis `since` (rapprochement quotidien). */
  listTransactions(since: Date): Promise<ProviderTransaction[]>;
}
