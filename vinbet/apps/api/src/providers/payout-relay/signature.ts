const encoder = new TextEncoder();

/**
 * Signature d'un ordre : hex(HMAC-SHA256(clé, "{timestamp}.{corps brut}")). Mêmes vecteurs que le relais Go
 * (`packages/shared/test-vectors/payout-order.json`).
 */
export async function signPayoutOrder(
  key: string,
  timestamp: string,
  rawBody: string,
): Promise<string> {
  const k = await crypto.subtle.importKey(
    'raw',
    encoder.encode(key),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const mac = await crypto.subtle.sign('HMAC', k, encoder.encode(`${timestamp}.${rawBody}`));
  return Array.from(new Uint8Array(mac), (b) => b.toString(16).padStart(2, '0')).join('');
}
