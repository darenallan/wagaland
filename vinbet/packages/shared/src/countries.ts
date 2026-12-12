/**
 * Référentiel des pays acceptés par VinBet — SOURCE UNIQUE.
 *
 * Utilisé par le front (sélecteur d'inscription, écrans Caisse) ET par l'API
 * (validation serveur). Ne jamais dupliquer cette liste ailleurs.
 * Spécification : docs/specs/03-referentiel-pays-reseaux.md
 *
 * Ce fichier est volontairement SANS dépendance : la validation fine des numéros
 * se fait avec libphonenumber-js (packages/shared/src/phone.ts, lot L1).
 */

export const COUNTRY_CODES = ['BF', 'CI', 'BJ', 'TG', 'SN', 'ML', 'NE'] as const;
export type CountryCode = (typeof COUNTRY_CODES)[number];

export type Currency = 'XOF';

/**
 * Comportement OTP propre à un réseau mobile money (doc SasPay « Paiements ») :
 * - none           : le client valide directement sur son téléphone ;
 * - before_payment : le client compose un code USSD AVANT le paiement, et le code
 *                    est envoyé dans le champ `otp` de POST /payments/softpay/ ;
 * - after_push     : le client reçoit un code APRÈS le push, envoyé à
 *                    POST /payments/{id}/confirm-otp/.
 * Les consignes USSD ne sont PAS codées en dur : elles viennent de
 * GET /pricing/my-rates/ (`otp_instructions`), mis en cache.
 */
export type OtpMode = 'none' | 'before_payment' | 'after_push';

export interface MobileNetwork {
  /** Code SasPay exact (`network` en dépôt, `method` en retrait). */
  readonly code: string;
  /** Nom affiché à l'utilisateur. */
  readonly name: string;
  readonly otpMode: OtpMode;
}

export interface Country {
  readonly iso2: CountryCode;
  readonly name: string;
  /** Indicatif sans « + », tel que renvoyé par libphonenumber (countryCallingCode). */
  readonly callingCode: string;
  readonly flag: string;
  readonly currency: Currency;
  /** Fuseau d'affichage par défaut (les dates sont stockées en UTC). */
  readonly timeZone: string;
  /** Nombre de chiffres du numéro national mobile. */
  readonly nationalNumberLength: number;
  /** Exemple de numéro mobile valide (métadonnées libphonenumber-js 1.13.18). */
  readonly exampleNational: string;
  /** Exemple formaté pour l'attribut placeholder du champ. */
  readonly examplePlaceholder: string;
  /**
   * Réseaux candidats au dépôt et au retrait. La disponibilité RÉELLE vient de
   * SasPay (GET /networks/ `is_active` + GET /pricing/my-rates/) : on affiche
   * l'intersection des deux.
   */
  readonly networks: readonly MobileNetwork[];
  /** Aide affichée sous le champ du numéro (facultatif). */
  readonly phoneHint?: string;
}

/** Ordre d'affichage = ordre de ce tableau. */
export const COUNTRIES = [
  {
    iso2: 'BF',
    name: 'Burkina Faso',
    callingCode: '226',
    flag: '🇧🇫',
    currency: 'XOF',
    timeZone: 'Africa/Ouagadougou',
    nationalNumberLength: 8,
    exampleNational: '70123456',
    examplePlaceholder: '70 12 34 56',
    networks: [
      { code: 'orange_bf', name: 'Orange Money', otpMode: 'before_payment' },
      { code: 'moov_bf', name: 'Moov Money', otpMode: 'none' },
    ],
  },
  {
    iso2: 'CI',
    name: "Côte d'Ivoire",
    callingCode: '225',
    flag: '🇨🇮',
    currency: 'XOF',
    timeZone: 'Africa/Abidjan',
    nationalNumberLength: 10,
    exampleNational: '0123456789',
    examplePlaceholder: '01 23 45 67 89',
    networks: [
      { code: 'orange_ci', name: 'Orange Money', otpMode: 'before_payment' },
      { code: 'mtn_ci', name: 'MTN MoMo', otpMode: 'none' },
      { code: 'moov_ci', name: 'Moov Money', otpMode: 'none' },
      { code: 'wave_ci', name: 'Wave', otpMode: 'none' },
    ],
  },
  {
    iso2: 'BJ',
    name: 'Bénin',
    callingCode: '229',
    flag: '🇧🇯',
    currency: 'XOF',
    timeZone: 'Africa/Porto-Novo',
    nationalNumberLength: 10,
    exampleNational: '0195123456',
    examplePlaceholder: '01 95 12 34 56',
    networks: [
      { code: 'mtn_bj', name: 'MTN MoMo', otpMode: 'none' },
      { code: 'moov_bj', name: 'Moov Money', otpMode: 'none' },
      { code: 'celtiis_bj', name: 'Celtiis Cash', otpMode: 'none' },
    ],
    phoneHint:
      'Depuis fin 2024, les numéros béninois ont 10 chiffres : ajoutez 01 devant votre ancien numéro.',
  },
  {
    iso2: 'TG',
    name: 'Togo',
    callingCode: '228',
    flag: '🇹🇬',
    currency: 'XOF',
    timeZone: 'Africa/Lome',
    nationalNumberLength: 8,
    exampleNational: '90112345',
    examplePlaceholder: '90 11 23 45',
    networks: [
      { code: 'togocel', name: 'Togocel Money', otpMode: 'none' },
      { code: 'moov_tg', name: 'Moov Money', otpMode: 'none' },
    ],
  },
  {
    iso2: 'SN',
    name: 'Sénégal',
    callingCode: '221',
    flag: '🇸🇳',
    currency: 'XOF',
    timeZone: 'Africa/Dakar',
    nationalNumberLength: 9,
    exampleNational: '701234567',
    examplePlaceholder: '70 123 45 67',
    networks: [
      { code: 'orange_sn', name: 'Orange Money', otpMode: 'none' },
      { code: 'wave_sn', name: 'Wave', otpMode: 'none' },
      { code: 'freemoney_sn', name: 'Free Money', otpMode: 'none' },
      { code: 'wizall_sn', name: 'Wizall Money', otpMode: 'after_push' },
    ],
  },
  {
    iso2: 'ML',
    name: 'Mali',
    callingCode: '223',
    flag: '🇲🇱',
    currency: 'XOF',
    timeZone: 'Africa/Bamako',
    nationalNumberLength: 8,
    exampleNational: '65012345',
    examplePlaceholder: '65 01 23 45',
    networks: [
      { code: 'orange_ml', name: 'Orange Money', otpMode: 'none' },
      { code: 'moov_ml', name: 'Moov Money', otpMode: 'none' },
      { code: 'mobi_cash_ml', name: 'Mobicash', otpMode: 'none' },
    ],
  },
  {
    iso2: 'NE',
    name: 'Niger',
    callingCode: '227',
    flag: '🇳🇪',
    currency: 'XOF',
    timeZone: 'Africa/Niamey',
    nationalNumberLength: 8,
    exampleNational: '93123456',
    examplePlaceholder: '93 12 34 56',
    // SasPay ne couvre que Airtel au Niger (décision DF-07).
    networks: [{ code: 'airtel_ne', name: 'Airtel Money', otpMode: 'none' }],
  },
] as const satisfies readonly Country[];

/** Pays présélectionné si la géolocalisation Cloudflare ne tombe pas dans la liste. */
export const DEFAULT_COUNTRY: CountryCode = 'BF';

export function isSupportedCountry(value: unknown): value is CountryCode {
  return typeof value === 'string' && (COUNTRY_CODES as readonly string[]).includes(value);
}

export function getCountry(iso2: CountryCode): Country {
  const country = COUNTRIES.find((c) => c.iso2 === iso2);
  if (!country) throw new Error(`Pays non supporté : ${iso2}`);
  return country;
}

/** Pays présélectionné à l'inscription, d'après l'en-tête `request.cf.country`. */
export function defaultCountryFor(cfCountry: string | null | undefined): CountryCode {
  return isSupportedCountry(cfCountry) ? cfCountry : DEFAULT_COUNTRY;
}

export function findNetwork(iso2: CountryCode, networkCode: string): MobileNetwork | undefined {
  return getCountry(iso2).networks.find((n) => n.code === networkCode);
}
