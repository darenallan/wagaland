import * as v from 'valibot';
import { PAYMENT_OTP_PATTERN } from '../limits.ts';

/** Schémas des dépôts (doc 05 § 3 quater). Montants en entiers XOF (DF-06). */

const xof = v.pipe(v.number(), v.safeInteger());
const uuid = v.pipe(v.string(), v.uuid());
const NETWORK_CODE_PATTERN = /^[a-z]+(_[a-z]+)?$/;

/** Statuts exposés au front : `INITIATING` est présenté comme `PENDING` (doc 05 § 3 quater). */
export const DEPOSIT_STATUSES = ['PENDING', 'CREDITED', 'FAILED', 'EXPIRED', 'REVIEW'] as const;
export type DepositStatus = (typeof DEPOSIT_STATUSES)[number];

export const DEPOSIT_NEXT_ACTIONS = ['wait', 'redirect', 'confirm_otp', 'none'] as const;
export type DepositNextAction = (typeof DEPOSIT_NEXT_ACTIONS)[number];

export const DEPOSIT_FAILURE_CODES = [
  'initiation_failed',
  'initiation_timeout',
  'provider_failed',
  'provider_cancelled',
] as const;
export type DepositFailureCode = (typeof DEPOSIT_FAILURE_CODES)[number];

export const DEPOSIT_NOTICES = ['airtel_only'] as const;

export const DepositNetworkOption = v.strictObject({
  code: v.pipe(v.string(), v.regex(NETWORK_CODE_PATTERN)),
  name: v.pipe(v.string(), v.minLength(1), v.maxLength(60)),
  otp: v.picklist(['none', 'before_payment', 'after_push']),
  otpInstructions: v.nullable(v.pipe(v.string(), v.maxLength(500))),
  min: xof,
  max: xof,
});
export type DepositNetworkOption = v.InferOutput<typeof DepositNetworkOption>;

export const DepositOptions = v.strictObject({
  country: v.pipe(v.string(), v.length(2)),
  currency: v.literal('XOF'),
  min: xof,
  max: xof,
  degraded: v.boolean(),
  checkoutFallback: v.boolean(),
  notice: v.nullable(v.picklist(DEPOSIT_NOTICES)),
  networks: v.array(DepositNetworkOption),
});
export type DepositOptions = v.InferOutput<typeof DepositOptions>;

export const Deposit = v.strictObject({
  id: uuid,
  method: v.picklist(['softpay', 'checkout']),
  network: v.nullable(v.pipe(v.string(), v.regex(NETWORK_CODE_PATTERN))),
  amount: xof,
  phoneMasked: v.string(),
  status: v.picklist(DEPOSIT_STATUSES),
  nextAction: v.picklist(DEPOSIT_NEXT_ACTIONS),
  redirectUrl: v.nullable(v.pipe(v.string(), v.maxLength(2048))),
  failureCode: v.nullable(v.picklist(DEPOSIT_FAILURE_CODES)),
  debited: v.nullable(xof),
  fee: v.nullable(xof),
  expiresAt: v.nullable(v.pipe(v.string(), v.isoTimestamp())),
  createdAt: v.pipe(v.string(), v.isoTimestamp()),
  creditedAt: v.nullable(v.pipe(v.string(), v.isoTimestamp())),
});
export type Deposit = v.InferOutput<typeof Deposit>;

const paymentOtp = v.pipe(v.string(), v.regex(PAYMENT_OTP_PATTERN));

/** Corps de `POST /api/deposits` (le numéro est normalisé côté serveur avec le pays du compte). */
export const CreateDepositBody = v.strictObject({
  amount: xof,
  network: v.optional(v.pipe(v.string(), v.maxLength(30), v.regex(NETWORK_CODE_PATTERN))),
  phone: v.pipe(v.string(), v.minLength(1), v.maxLength(25)),
  otp: v.optional(paymentOtp),
});
export type CreateDepositBody = v.InferOutput<typeof CreateDepositBody>;

export const ConfirmDepositOtpBody = v.strictObject({ otp: paymentOtp });
export type ConfirmDepositOtpBody = v.InferOutput<typeof ConfirmDepositOtpBody>;

/** Id d'URL : UUID validé avant toute requête SQL. */
export const DepositId = uuid;

/** En-tête `Idempotency-Key` d'une création de dépôt : UUID. */
export const ClientKey = uuid;
