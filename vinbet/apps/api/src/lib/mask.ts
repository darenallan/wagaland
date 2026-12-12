/**
 * Masquage des données sensibles pour les logs (doc 02 § 6).
 */

/**
 * `+22670123456` → `+226•••••456` : on garde l'indicatif (+ 3 chiffres) et les 3 derniers
 * chiffres. Un numéro trop court est masqué en entier.
 */
export function maskPhone(phone: string): string {
  const compact = phone.replace(/[\s().-]/g, '');
  if (compact.length < 9) return '•'.repeat(Math.max(compact.length, 3));
  const hasPlus = compact.startsWith('+');
  const head = compact.slice(0, hasPlus ? 4 : 3);
  const tail = compact.slice(-3);
  const hidden = compact.length - head.length - tail.length;
  return `${head}${'•'.repeat(Math.max(hidden, 1))}${tail}`;
}

const SENSITIVE_KEY =
  /otp|token|secret|pepper|password|passwd|authorization|cookie|signature|api[-_]?key|private|credential|^sid$|session[-_]?id|hmac/i;
const PHONE_KEY = /phone|msisdn/i;
const REDACTED = '[redacted]';
const MAX_DEPTH = 6;

/**
 * Copie profonde d'une valeur de log avec :
 *  - les clés sensibles (OTP, jetons, clés, cookies, signatures…) remplacées par `[redacted]` ;
 *  - les clés de type téléphone masquées via `maskPhone`.
 * Ne lève jamais : un log ne doit pas faire échouer une requête.
 */
export function sanitizeForLog(value: unknown, depth = 0): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'bigint') return value.toString();
  if (typeof value !== 'object') return value;
  if (depth >= MAX_DEPTH) return '[truncated]';
  if (value instanceof Error) {
    return { name: value.name, code: (value as { code?: unknown }).code };
  }
  if (Array.isArray(value)) return value.map((v) => sanitizeForLog(v, depth + 1));
  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    if (SENSITIVE_KEY.test(key)) out[key] = REDACTED;
    else if (PHONE_KEY.test(key) && typeof val === 'string') out[key] = maskPhone(val);
    else out[key] = sanitizeForLog(val, depth + 1);
  }
  return out;
}
