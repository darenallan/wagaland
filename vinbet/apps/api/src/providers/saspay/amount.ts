import type { Xof } from '@vinbet/shared/money';
import { isXof } from '@vinbet/shared/money';

/**
 * Conversion des montants, UNIQUEMENT ici (doc 08 § 5, CLAUDE.md « Argent ») :
 * nous manipulons des entiers XOF, SasPay des chaînes décimales (`"2500.00"`).
 */

/** 2000 → `"2000.00"`. Refuse tout ce qui n'est pas un entier XOF positif. */
export function toSaspayAmount(amount: Xof): string {
  if (!isXof(amount) || amount <= 0) throw new RangeError('montant XOF invalide');
  return `${amount}.00`;
}

/**
 * `"2000.00"` → 2000. Renvoie `null` si la valeur n'est pas un décimal strict ou si sa partie
 * décimale n'est pas nulle (anomalie : le XOF n'a pas de centimes, doc 08 § 7).
 */
export function fromSaspayAmount(raw: unknown): Xof | null {
  if (typeof raw !== 'string') return null;
  const m = /^(\d{1,15})(?:\.(\d{1,6}))?$/.exec(raw.trim());
  if (!m) return null;
  const fraction = m[2];
  if (fraction !== undefined && /[1-9]/.test(fraction)) return null;
  const value = Number(m[1]);
  return Number.isSafeInteger(value) ? value : null;
}

/** Borne basse arrondie à l'entier supérieur (minimum d'un palier de tarif). */
export function ceilSaspayAmount(raw: unknown): Xof | null {
  const parsed = decimalParts(raw);
  if (!parsed) return null;
  return parsed.fraction ? parsed.whole + 1 : parsed.whole;
}

/** Borne haute arrondie à l'entier inférieur (maximum d'un palier de tarif). */
export function floorSaspayAmount(raw: unknown): Xof | null {
  return decimalParts(raw)?.whole ?? null;
}

function decimalParts(raw: unknown): { whole: number; fraction: boolean } | null {
  if (typeof raw !== 'string') return null;
  const m = /^(\d{1,15})(?:\.(\d{1,6}))?$/.exec(raw.trim());
  if (!m) return null;
  const whole = Number(m[1]);
  if (!Number.isSafeInteger(whole)) return null;
  return { whole, fraction: m[2] !== undefined && /[1-9]/.test(m[2]) };
}
