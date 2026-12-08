import { SERVER_SEED_PATTERN, UNIFORM_RANGE, commitmentOf, randomBlock, uniform53 } from './rng.ts';

/**
 * Règles d'Envol (doc 10/envol §§ 3 à 5). Fonctions PURES et déterministes : même graine, même résultat.
 * Multiplicateurs en CENTIÈMES entiers (`m100` : 250 = ×2,50). Montants en XOF entiers.
 */

export const CRASH_CONTEXT = 'crash';
export const MIN_M100 = 100;

/** Multiplicateur final d'une manche à partir de l'uniforme `U` (doc 10/envol § 3). */
export function crashM100FromUniform(u: bigint, rtpBp: number, capM100: number): number {
  if (u < 0n || u >= UNIFORM_RANGE) throw new RangeError('uniforme hors plage');
  const raw = (BigInt(rtpBp) * UNIFORM_RANGE) / (100n * (UNIFORM_RANGE - u));
  const clamped =
    raw < BigInt(MIN_M100) ? BigInt(MIN_M100) : raw > BigInt(capM100) ? BigInt(capM100) : raw;
  return Number(clamped);
}

/** Résultat d'une manche depuis sa graine et son numéro. */
export async function crashRound(
  serverSeedHex: string,
  nonce: number,
  rtpBp: number,
  capM100: number,
): Promise<{ u: bigint; m100: number }> {
  const u = uniform53(await randomBlock(serverSeedHex, CRASH_CONTEXT, nonce, 0));
  return { u, m100: crashM100FromUniform(u, rtpBp, capM100) };
}

/** Multiplicateur affiché/encaissable à `tMs` ms après le départ (taux en millionièmes par ms). */
export function m100AtMs(tMs: number, rateMicro: number): number {
  if (tMs <= 0) return MIN_M100;
  return Math.max(MIN_M100, Math.floor(100 * Math.exp((rateMicro / 1_000_000) * tMs)));
}

/** Durée du vol : jusqu'à ce que la courbe atteigne `M100`, au moins 1 s. */
export function runMsFor(m100: number, rateMicro: number): number {
  const ms = Math.ceil(Math.log(m100 / 100) / (rateMicro / 1_000_000));
  return Math.max(1_000, ms);
}

/** Paiement total (mise comprise) à `m100`, plafonné par `maxPayout`. */
export function payoutFor(stake: number, m100: number, maxPayout: number): number {
  return Math.min(Math.floor((stake * m100) / 100), maxPayout);
}

/** Multiplicateur auquel un pari atteint le plafond de paiement (encaissement automatique, doc 09 § 5). */
export function maxPayoutM100(stake: number, maxPayout: number): number {
  return Math.ceil((maxPayout * 100) / stake);
}

export interface CrashBetRules {
  readonly stake: number;
  readonly autoCashoutM100: number | null;
  readonly maxPayout: number;
  readonly capM100: number;
}

/** Multiplicateur d'encaissement automatique effectif : le plus tôt de l'automatique choisi, du plafond de paiement et du plafond de manche. */
export function effectiveTargetM100(bet: CrashBetRules): number {
  return Math.min(
    bet.autoCashoutM100 ?? bet.capM100,
    maxPayoutM100(bet.stake, bet.maxPayout),
    bet.capM100,
  );
}

export type BetDecision =
  | { readonly status: 'WON'; readonly m100: number; readonly payout: number }
  | { readonly status: 'LOST' };

/**
 * Sort d'un pari à la fin d'une manche (`resultM100`). `manualM100` : multiplicateur d'un encaissement
 * manuel déjà accepté par le serveur (≤ `resultM100`). Sans lui, seul l'encaissement automatique joue.
 * Gagne si le multiplicateur d'encaissement est ≤ au résultat (P(M ≥ x) = rtp / x).
 */
export function decideBet(
  bet: CrashBetRules,
  resultM100: number,
  manualM100: number | null,
): BetDecision {
  const target = effectiveTargetM100(bet);
  const candidates: number[] = [];
  if (manualM100 !== null && manualM100 <= resultM100) candidates.push(manualM100);
  if (target <= resultM100) candidates.push(target);
  if (candidates.length === 0) return { status: 'LOST' };
  const m100 = Math.min(...candidates);
  return { status: 'WON', m100, payout: payoutFor(bet.stake, m100, bet.maxPayout) };
}

/** Vérification publique d'une manche (page « Vérifier une partie », tests). */
export async function verifyCrashRound(input: {
  serverSeed: string;
  nonce: number;
  commitment: string;
  resultM100: number;
  rtpBp: number;
  capM100: number;
}): Promise<{ commitmentOk: boolean; resultOk: boolean }> {
  if (!SERVER_SEED_PATTERN.test(input.serverSeed)) return { commitmentOk: false, resultOk: false };
  const commitmentOk = (await commitmentOf(input.serverSeed)) === input.commitment;
  const { m100 } = await crashRound(input.serverSeed, input.nonce, input.rtpBp, input.capM100);
  return { commitmentOk, resultOk: m100 === input.resultM100 };
}
