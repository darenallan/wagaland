/**
 * Validation des numéros — UNIQUE implémentation, partagée front et API (doc 03 § 2).
 * `libphonenumber-js` est épinglé en version exacte : toute mise à jour passe par les tests de ce fichier.
 */
import { parsePhoneNumberFromString } from 'libphonenumber-js/max';
import { COUNTRIES, isSupportedCountry, type CountryCode } from './countries.ts';

export type PhoneErrorCode = 'country_not_supported' | 'phone_invalid' | 'phone_not_mobile';

export type PhoneValidation =
  | { readonly ok: true; readonly e164: string; readonly country: CountryCode }
  | {
      readonly ok: false;
      readonly code: PhoneErrorCode;
      /** Aide complémentaire (Bénin : `bj_add_01`). */
      readonly hint?: 'bj_add_01';
    };

const SUPPORTED_CALLING_CODES: ReadonlySet<string> = new Set(COUNTRIES.map((c) => c.callingCode));

/** `country` : pays choisi (ISO2) ; `nationalInput` : saisie libre (espaces, tirets, `+`, `00` tolérés). */
export function validatePhone(country: string, nationalInput: string): PhoneValidation {
  // Étape 2 du doc 03 : le pays choisi doit appartenir à la liste fermée.
  if (!isSupportedCountry(country)) return { ok: false, code: 'country_not_supported' };

  const raw = nationalInput.trim();
  // `00` international → `+`
  const input = raw.startsWith('00') ? `+${raw.slice(2)}` : raw;
  const parsed = parsePhoneNumberFromString(input, country);
  if (!parsed) return { ok: false, code: 'phone_invalid', ...bjHint(country, input) };

  // Indicatif hors des 7 pays (ex. +33, +234) : refusé AVANT toute validation fine, valide ou non.
  if (!SUPPORTED_CALLING_CODES.has(parsed.countryCallingCode)) {
    return { ok: false, code: 'country_not_supported' };
  }
  const detected = parsed.country;
  if (!parsed.isValid() || !detected || !isSupportedCountry(detected)) {
    return { ok: false, code: 'phone_invalid', ...bjHint(country, input) };
  }
  const type = parsed.getType();
  if (type !== 'MOBILE' && type !== 'FIXED_LINE_OR_MOBILE') {
    return { ok: false, code: 'phone_not_mobile' };
  }
  // On retient le pays du NUMÉRO, pas celui du sélecteur.
  return { ok: true, e164: parsed.number, country: detected };
}

/** Bénin : un ancien numéro à 8 chiffres devient valide en ajoutant `01` (doc 03 § 2). */
function bjHint(country: CountryCode, input: string): { hint?: 'bj_add_01' } {
  if (country !== 'BJ') return {};
  const digits = input.replace(/\D/g, '');
  if (digits.length !== 8) return {};
  const fixed = parsePhoneNumberFromString(`01${digits}`, 'BJ');
  return fixed?.isValid() ? { hint: 'bj_add_01' } : {};
}

/** `+22670123456` → `+226•••••456` (affichage seulement ; le masquage des logs est côté API). */
export function maskE164(e164: string): string {
  const head = e164.slice(0, 4);
  const tail = e164.slice(-3);
  return `${head}${'•'.repeat(Math.max(e164.length - 7, 1))}${tail}`;
}
