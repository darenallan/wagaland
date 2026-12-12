import type { Xof } from '@vinbet/shared/money';

/**
 * Contrat du relais de payout côté Worker (doc 08 §§ 21-22). Le Worker ne connaît NI la clé SasPay PAYOUT NI
 * l'API de payout de SasPay : il signe un ordre, le relais exécute. Toute incertitude reste `unknown`.
 */

/** Ordre signé : tout ce que le relais a le droit d'exécuter (miroir de `apps/payout-relay/internal/order`). */
export interface PayoutOrder {
  /** Identifiant du retrait = `Idempotency-Key` chez SasPay. */
  readonly orderId: string;
  readonly country: string;
  readonly network: string;
  /** E.164 avec « + ». */
  readonly msisdn: string;
  readonly amount: Xof;
  readonly currency: 'XOF';
  /** Secondes Unix. */
  readonly issuedAt: number;
  readonly expiresAt: number;
}

export type SendOutcome =
  | { readonly outcome: 'accepted'; readonly payoutId: string }
  /** Refus DÉFINITIF de SasPay : aucun payout n'existe, les fonds peuvent être libérés. */
  | { readonly outcome: 'rejected'; readonly code: string }
  /**
   * Incertain : les fonds RESTENT bloqués et l'ordre se rejoue à l'identique (idempotent).
   * `relayRefused` : le relais lui-même a refusé l'ordre (401, 413, 422, 503…) → alerte, jamais de libération.
   */
  | { readonly outcome: 'unknown'; readonly code: string; readonly relayRefused: boolean };

export type ProviderPayoutStatus = 'PENDING' | 'SUCCESS' | 'FAILED' | 'UNKNOWN';

export type VerifyOutcome =
  | {
      readonly outcome: 'verified';
      readonly status: ProviderPayoutStatus;
      readonly flowDirection: string | null;
      readonly currency: string | null;
      /** `null` = absent ou non entier (anomalie). */
      readonly requestedAmount: Xof | null;
      readonly netAmount: Xof | null;
    }
  | { readonly outcome: 'unknown'; readonly code: string };

export interface PayoutRelayClient {
  sendPayout(order: PayoutOrder): Promise<SendOutcome>;
  verifyPayout(payoutId: string): Promise<VerifyOutcome>;
}
