import * as v from 'valibot';
import { WITHDRAWAL_CODE_PATTERN } from '../limits.ts';

/** Schémas des retraits (doc 05 § 3 quinquies). Montants en entiers XOF (DF-06). Aucun champ « bénéficiaire » (DF-23). */

const xof = v.pipe(v.number(), v.safeInteger());
const uuid = v.pipe(v.string(), v.uuid());
const NETWORK_CODE_PATTERN = /^[a-z]+(_[a-z]+)?$/;
const networkCode = v.pipe(v.string(), v.maxLength(30), v.regex(NETWORK_CODE_PATTERN));

export const WITHDRAWAL_STATUSES = [
  'HELD',
  'APPROVED',
  'SENDING',
  'PENDING',
  'UNKNOWN',
  'PAID',
  'FAILED',
  'REJECTED',
  'CANCELLED',
  'REVIEW',
] as const;
export type WithdrawalStatus = (typeof WITHDRAWAL_STATUSES)[number];

export const WITHDRAWAL_PHASES = [
  'awaiting_approval',
  'sending',
  'paid',
  'returned',
  'review',
] as const;
export type WithdrawalPhase = (typeof WITHDRAWAL_PHASES)[number];

/** Regroupe les états en phases : seule `phase` pilote les textes du front (doc 05 § 3 quinquies). */
export function withdrawalPhase(status: WithdrawalStatus): WithdrawalPhase {
  switch (status) {
    case 'HELD':
      return 'awaiting_approval';
    case 'APPROVED':
    case 'SENDING':
    case 'PENDING':
    case 'UNKNOWN':
      return 'sending';
    case 'PAID':
      return 'paid';
    case 'FAILED':
    case 'REJECTED':
    case 'CANCELLED':
      return 'returned';
    case 'REVIEW':
      return 'review';
  }
}

/** Estimation des frais (doc 08 § 17) : jamais un tarif exact. */
export const WithdrawalFeeEstimate = v.strictObject({
  percent: v.pipe(v.number(), v.minValue(0), v.maxValue(100)),
  min: xof,
  cap: v.nullable(xof),
});
export type WithdrawalFeeEstimate = v.InferOutput<typeof WithdrawalFeeEstimate>;

export const WithdrawalNetworkOption = v.strictObject({
  code: networkCode,
  name: v.pipe(v.string(), v.minLength(1), v.maxLength(60)),
  min: xof,
  max: xof,
  feeEstimate: v.nullable(WithdrawalFeeEstimate),
});
export type WithdrawalNetworkOption = v.InferOutput<typeof WithdrawalNetworkOption>;

export const WithdrawalOptions = v.strictObject({
  country: v.pipe(v.string(), v.length(2)),
  currency: v.literal('XOF'),
  min: xof,
  max: xof,
  available: xof,
  beneficiaryMasked: v.string(),
  paused: v.boolean(),
  networks: v.array(WithdrawalNetworkOption),
});
export type WithdrawalOptions = v.InferOutput<typeof WithdrawalOptions>;

export const Withdrawal = v.strictObject({
  id: uuid,
  network: networkCode,
  amount: xof,
  beneficiaryMasked: v.string(),
  status: v.picklist(WITHDRAWAL_STATUSES),
  phase: v.picklist(WITHDRAWAL_PHASES),
  canCancel: v.boolean(),
  net: v.nullable(xof),
  fee: v.nullable(xof),
  createdAt: v.pipe(v.string(), v.isoTimestamp()),
  paidAt: v.nullable(v.pipe(v.string(), v.isoTimestamp())),
});
export type Withdrawal = v.InferOutput<typeof Withdrawal>;

export const WithdrawalList = v.strictObject({
  items: v.array(Withdrawal),
  nextCursor: v.nullable(v.string()),
});
export type WithdrawalList = v.InferOutput<typeof WithdrawalList>;

/** Corps de `POST /api/withdrawals/otp` : aucun bénéficiaire (champ inconnu → 400). */
export const StartWithdrawalOtpBody = v.strictObject({ amount: xof, network: networkCode });
export type StartWithdrawalOtpBody = v.InferOutput<typeof StartWithdrawalOtpBody>;

export const StartWithdrawalOtpResult = v.strictObject({
  challengeId: uuid,
  resendAvailableAt: v.pipe(v.string(), v.isoTimestamp()),
  expiresAt: v.pipe(v.string(), v.isoTimestamp()),
});
export type StartWithdrawalOtpResult = v.InferOutput<typeof StartWithdrawalOtpResult>;

/** Corps de `POST /api/withdrawals`. */
export const CreateWithdrawalBody = v.strictObject({
  amount: xof,
  network: networkCode,
  challengeId: uuid,
  code: v.pipe(v.string(), v.regex(WITHDRAWAL_CODE_PATTERN)),
});
export type CreateWithdrawalBody = v.InferOutput<typeof CreateWithdrawalBody>;

export const WithdrawalId = uuid;
