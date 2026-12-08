import * as v from 'valibot';
import { SERVER_SEED_PATTERN } from './rng.ts';

/**
 * Protocole WebSocket d'Envol (doc 10/envol § 6). Schémas stricts, `v: 1`. Aucun message ne porte de solde.
 */
const uuid = v.pipe(v.string(), v.uuid());
const int = v.pipe(v.number(), v.safeInteger());
const isoTime = v.pipe(v.string(), v.isoTimestamp());
const hex64 = v.pipe(v.string(), v.regex(/^[0-9a-f]{64}$/));

export const MAX_CLIENT_MESSAGE_BYTES = 1024;
export const MAX_CLIENT_MESSAGES_PER_SECOND = 5;

// --- Client → serveur ---
export const PlaceBetMessage = v.strictObject({
  v: v.literal(1),
  t: v.literal('place_bet'),
  clientRef: uuid,
  stake: int,
  autoCashoutM100: v.optional(int),
});
export const CashOutMessage = v.strictObject({
  v: v.literal(1),
  t: v.literal('cash_out'),
  betId: uuid,
});
export const PingMessage = v.strictObject({ v: v.literal(1), t: v.literal('ping'), n: int });
export const ClientMessage = v.variant('t', [PlaceBetMessage, CashOutMessage, PingMessage]);
export type ClientMessage = v.InferOutput<typeof ClientMessage>;

// --- Serveur → client ---
export const ROUND_PHASES = ['BETTING', 'RUNNING', 'ENDED'] as const;
export type RoundPhase = (typeof ROUND_PHASES)[number];

export const RoundView = v.strictObject({
  id: uuid,
  nonce: int,
  phase: v.picklist(ROUND_PHASES),
  commitment: hex64,
  bettingEndsAt: isoTime,
  startedAt: v.nullable(isoTime),
  endedAt: v.nullable(isoTime),
  resultM100: v.nullable(int),
  serverSeed: v.nullable(v.pipe(v.string(), v.regex(SERVER_SEED_PATTERN))),
});
export type RoundView = v.InferOutput<typeof RoundView>;

export const BET_STATUSES = ['PLACED', 'WON', 'LOST', 'REFUNDED'] as const;
export const BetView = v.strictObject({
  id: uuid,
  stake: int,
  autoCashoutM100: v.nullable(int),
  status: v.picklist(BET_STATUSES),
  cashedM100: v.nullable(int),
  payout: v.nullable(int),
});
export type BetView = v.InferOutput<typeof BetView>;

export const HistoryItem = v.strictObject({ id: uuid, nonce: int, resultM100: int });
export type HistoryItem = v.InferOutput<typeof HistoryItem>;

export const CrashLimits = v.strictObject({
  minBet: int,
  maxBet: int,
  maxPayout: int,
  capM100: int,
  minAutoCashoutM100: int,
  rtpBp: int,
});
export type CrashLimits = v.InferOutput<typeof CrashLimits>;

const gameErrorCode = v.picklist([
  'bet_out_of_range',
  'round_closed',
  'already_bet',
  'too_late',
  'game_unavailable',
  'insufficient_funds',
  'rate_limited',
  'validation_failed',
  'internal_error',
]);
export type GameErrorCode = v.InferOutput<typeof gameErrorCode>;

export const HelloMessage = v.strictObject({
  v: v.literal(1),
  t: v.literal('hello'),
  serverTime: isoTime,
  limits: CrashLimits,
  rateMicro: int,
  round: v.nullable(RoundView),
  myBet: v.nullable(BetView),
  history: v.array(HistoryItem),
  bets: v.strictObject({ count: int, total: int }),
});
export const RoundOpenMessage = v.strictObject({
  v: v.literal(1),
  t: v.literal('round_open'),
  round: RoundView,
  history: v.array(HistoryItem),
});
export const BetsMessage = v.strictObject({
  v: v.literal(1),
  t: v.literal('bets'),
  count: int,
  total: int,
});
export const RoundStartMessage = v.strictObject({
  v: v.literal(1),
  t: v.literal('round_start'),
  id: uuid,
  startedAt: isoTime,
  rateMicro: int,
});
export const BetAcceptedMessage = v.strictObject({
  v: v.literal(1),
  t: v.literal('bet_accepted'),
  clientRef: uuid,
  bet: BetView,
});
export const BetRejectedMessage = v.strictObject({
  v: v.literal(1),
  t: v.literal('bet_rejected'),
  clientRef: uuid,
  code: gameErrorCode,
});
export const CashedOutMessage = v.strictObject({
  v: v.literal(1),
  t: v.literal('cashed_out'),
  betId: uuid,
  m100: int,
  payout: int,
});
export const CashoutRejectedMessage = v.strictObject({
  v: v.literal(1),
  t: v.literal('cashout_rejected'),
  betId: uuid,
  code: gameErrorCode,
});
export const RoundEndMessage = v.strictObject({
  v: v.literal(1),
  t: v.literal('round_end'),
  round: RoundView,
  you: v.nullable(BetView),
});
export const PongMessage = v.strictObject({
  v: v.literal(1),
  t: v.literal('pong'),
  n: int,
  serverTime: isoTime,
});
export const ErrorMessage = v.strictObject({
  v: v.literal(1),
  t: v.literal('error'),
  code: gameErrorCode,
});

export const ServerMessage = v.variant('t', [
  HelloMessage,
  RoundOpenMessage,
  BetsMessage,
  RoundStartMessage,
  BetAcceptedMessage,
  BetRejectedMessage,
  CashedOutMessage,
  CashoutRejectedMessage,
  RoundEndMessage,
  PongMessage,
  ErrorMessage,
]);
export type ServerMessage = v.InferOutput<typeof ServerMessage>;
