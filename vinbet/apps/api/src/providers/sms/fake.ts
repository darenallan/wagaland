import type { Logger } from '../../lib/logger.ts';
import type { SmsMessage, SmsProvider } from './types.ts';

/**
 * Faux SMS : n'existe qu'en `APP_ENV=local` et en test. Journalise le message (le code y figure :
 * exception documentée à doc 02 § 6, LOCAL SEULEMENT) et garde les 50 derniers en mémoire pour
 * `GET /api/_dev/last-otp`.
 */
const MAX_OUTBOX = 50;
const outbox: SmsMessage[] = [];

export function createFakeSms(log: Logger): SmsProvider {
  return {
    send(message) {
      outbox.push(message);
      if (outbox.length > MAX_OUTBOX) outbox.shift();
      log.info('otp.fake_sms', {
        phone: message.to,
        text: message.text,
        reference: message.reference,
      });
      return Promise.resolve({ providerMessageId: `fake-${message.reference}` });
    },
  };
}

/** Dernier SMS fictif envoyé à ce numéro, ou `undefined`. */
export function lastFakeSms(to: string): SmsMessage | undefined {
  for (let i = outbox.length - 1; i >= 0; i--) {
    const m = outbox[i];
    if (m?.to === to) return m;
  }
  return undefined;
}

export function clearFakeSmsOutbox(): void {
  outbox.length = 0;
}
