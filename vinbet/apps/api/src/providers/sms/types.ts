/** Fournisseur de SMS (doc 06 § 6). Les appels sortants passent UNIQUEMENT par `providers/` (doc 02 § 1). */
export interface SmsMessage {
  /** E.164. */
  readonly to: string;
  readonly text: string;
  /** Identifiant du défi OTP (corrélation, jamais le code). */
  readonly reference: string;
}

export interface SmsProvider {
  send(message: SmsMessage): Promise<{ providerMessageId: string }>;
}
