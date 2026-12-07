import { getCountry, type CountryCode } from '@vinbet/shared/countries';

/**
 * Numéro du compte (E.164) → saisie nationale pour pré-remplir « Numéro Mobile Money à débiter ».
 * Le joueur peut le modifier : c'est le numéro réellement débité qui part à l'API (doc 08 § 2).
 */
export function nationalFromE164(e164: string, country: CountryCode): string {
  const prefix = `+${getCountry(country).callingCode}`;
  return e164.startsWith(prefix) ? e164.slice(prefix.length) : e164;
}
