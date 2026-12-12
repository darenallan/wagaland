/**
 * Vérification de la signature des webhooks SasPay (doc 08 § 6, doc 13 § V4 ter) :
 * HMAC-SHA256 sur `"{timestamp}.{corps brut}"`, hexadécimal minuscule, comparaison en temps constant,
 * tolérance d'horloge de 300 s (passé ET futur). Le corps est signé octet par octet, jamais re-sérialisé.
 */

export const WEBHOOK_TOLERANCE_SECONDS = 300;

export type WebhookCheck = 'ok' | 'missing_header' | 'stale' | 'bad_signature';

const encoder = new TextEncoder();

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export async function checkWebhookSignature(input: {
  readonly rawBody: Uint8Array;
  readonly signature: string | undefined;
  readonly timestamp: string | undefined;
  /** Secret courant, puis éventuellement l'ancien (rotation). */
  readonly secrets: readonly string[];
  readonly nowSeconds: number;
}): Promise<WebhookCheck> {
  const { signature, timestamp } = input;
  if (signature === undefined || !/^[0-9a-f]{64}$/.test(signature)) return 'missing_header';
  if (timestamp === undefined || !/^[0-9]{1,12}$/.test(timestamp)) return 'missing_header';
  if (Math.abs(input.nowSeconds - Number(timestamp)) > WEBHOOK_TOLERANCE_SECONDS) return 'stale';

  const prefix = encoder.encode(`${timestamp}.`);
  const signed = new Uint8Array(prefix.length + input.rawBody.length);
  signed.set(prefix, 0);
  signed.set(input.rawBody, prefix.length);
  const expected = hexToBytes(signature);

  let ok = false;
  for (const secret of input.secrets) {
    const key = await crypto.subtle.importKey(
      'raw',
      encoder.encode(secret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['verify'],
    );
    // `verify` compare en temps constant.
    if (await crypto.subtle.verify('HMAC', key, expected, signed)) ok = true;
  }
  return ok ? 'ok' : 'bad_signature';
}
