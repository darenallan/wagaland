import * as v from 'valibot';
import { COUNTRY_CODES } from '../countries.ts';

/**
 * Schémas d'authentification (doc 05). `strictObject` : tout champ non déclaré est refusé.
 * Les mêmes schémas servent à l'API (validation) et au front (types, tests de contrat).
 */

export const OtpStartBody = v.strictObject({
  country: v.picklist(COUNTRY_CODES),
  phone: v.pipe(v.string(), v.minLength(1), v.maxLength(25)),
  turnstileToken: v.pipe(v.string(), v.minLength(1), v.maxLength(2048)),
});
export type OtpStartBody = v.InferOutput<typeof OtpStartBody>;

export const OtpVerifyBody = v.strictObject({
  challengeId: v.pipe(v.string(), v.uuid()),
  code: v.pipe(v.string(), v.regex(/^[0-9]{6}$/)),
});
export type OtpVerifyBody = v.InferOutput<typeof OtpVerifyBody>;

/** Prénom / nom : NFC + trim, 1 à 60 caractères, lettres Unicode, espace, `-`, `'`/`’` ; pas de chiffres. */
const NAME_PATTERN = /^[\p{L}\p{M}]+(?:[ '’-][\p{L}\p{M}]+)*$/u;
const Name = v.pipe(
  v.string(),
  v.transform((s) => s.normalize('NFC').trim()),
  v.minLength(1),
  v.maxLength(60),
  v.regex(NAME_PATTERN),
);
export const ProfileBody = v.strictObject({ firstName: Name, lastName: Name });
export type ProfileBody = v.InferOutput<typeof ProfileBody>;

/* ------------------------------ Réponses ------------------------------ */

export const Me = v.strictObject({
  id: v.pipe(v.string(), v.uuid()),
  phone: v.pipe(v.string(), v.regex(/^\+[1-9][0-9]{7,14}$/)),
  country: v.picklist(COUNTRY_CODES),
  firstName: v.nullable(v.string()),
  lastName: v.nullable(v.string()),
  status: v.picklist(['PENDING_PROFILE', 'ACTIVE']),
  createdAt: v.pipe(v.string(), v.isoTimestamp()),
});
export type Me = v.InferOutput<typeof Me>;

export const OtpStartResponse = v.strictObject({
  challengeId: v.pipe(v.string(), v.uuid()),
  country: v.picklist(COUNTRY_CODES),
  phoneMasked: v.string(),
  expiresAt: v.pipe(v.string(), v.isoTimestamp()),
  resendAvailableAt: v.pipe(v.string(), v.isoTimestamp()),
});
export type OtpStartResponse = v.InferOutput<typeof OtpStartResponse>;

export const OtpVerifyResponse = v.strictObject({ user: Me, isNewUser: v.boolean() });
export type OtpVerifyResponse = v.InferOutput<typeof OtpVerifyResponse>;

export const PreselectResponse = v.strictObject({ country: v.picklist(COUNTRY_CODES) });
export type PreselectResponse = v.InferOutput<typeof PreselectResponse>;

export const DevLastOtpResponse = v.strictObject({
  challengeId: v.pipe(v.string(), v.uuid()),
  code: v.pipe(v.string(), v.regex(/^[0-9]{6}$/)),
  phone: v.string(),
});
export type DevLastOtpResponse = v.InferOutput<typeof DevLastOtpResponse>;
