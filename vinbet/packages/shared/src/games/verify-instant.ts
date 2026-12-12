import { drawerFor } from './draw.ts';
import { resolveCoinflip } from './coinflip.ts';
import { resolveDice } from './dice.ts';
import {
  instantPayout,
  isInstantEngine,
  minesM100,
  parseInstantConfig,
  type CoinflipConfig,
  type DiceConfig,
  type MinesConfig,
  type WheelConfig,
} from './instant-config.ts';
import { minesLayout } from './mines.ts';
import { commitmentOf } from './rng.ts';
import { resolveWheel } from './wheel.ts';

/**
 * Vérification d'un pari instantané TERMINÉ à partir de ses seules données publiques (doc 09 § 14.6) :
 * graine serveur révélée, graine client, nonce, paramètres et instantané de configuration. Même code que le
 * serveur : le navigateur ne croit jamais le serveur sur parole.
 */

export interface VerifiableBet {
  readonly status: 'WON' | 'LOST' | 'REFUNDED';
  readonly stake: number;
  readonly payout: number | null;
  readonly m100: number;
  readonly params: Record<string, unknown>;
  readonly result: Record<string, unknown>;
  readonly seed: {
    readonly commitment: string;
    readonly clientSeed: string;
    readonly nonce: number;
    readonly revealedSeed: string | null;
  };
  readonly config?: Record<string, unknown> | undefined;
}

export type InstantVerdict =
  /** La graine n'est pas encore révélée (la paire est active) : rien à vérifier. */
  | { readonly state: 'unrevealed' }
  | {
      readonly state: 'checked';
      readonly commitmentOk: boolean;
      readonly resultOk: boolean;
      readonly paymentOk: boolean;
    };

/** Sérialisation canonique (clés triées) : l'ordre des clés JSON ne compte pas. */
function canon(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canon).join(',')}]`;
  if (typeof value === 'object' && value !== null) {
    const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0,
    );
    return `{${entries.map(([k, x]) => `${JSON.stringify(k)}:${canon(x)}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

const isInt = (x: unknown): x is number => typeof x === 'number' && Number.isInteger(x);

async function minesOk(
  bet: VerifiableBet,
  config: MinesConfig,
  serverSeed: string,
): Promise<boolean> {
  const mines = bet.params.mines;
  if (!isInt(mines)) return false;
  const draw = await drawerFor(serverSeed, 'mines', bet.seed.clientSeed, bet.seed.nonce);
  const layout = minesLayout(config.cells, mines, draw);
  const { picks, hit } = bet.result as { picks?: unknown; hit?: unknown };
  if (!Array.isArray(picks) || !picks.every(isInt)) return false;
  if (canon(bet.result.mines) !== canon(layout)) return false;
  if (new Set(picks).size !== picks.length) return false;
  if (picks.some((c) => c < 0 || c >= config.cells || layout.includes(c))) return false;
  if (bet.status === 'LOST') {
    return isInt(hit) && layout.includes(hit) && !picks.includes(hit) && bet.m100 === 0;
  }
  if (hit !== null) return false;
  if (bet.status === 'REFUNDED') return picks.length === 0 && bet.m100 === 100;
  return (
    picks.length >= 1 && bet.m100 === minesM100(config.cells, mines, picks.length, config.rtpBp)
  );
}

export async function verifyInstantBet(
  engine: string,
  bet: VerifiableBet,
): Promise<InstantVerdict> {
  const serverSeed = bet.seed.revealedSeed;
  if (serverSeed === null) return { state: 'unrevealed' };
  const commitmentOk = (await commitmentOf(serverSeed)) === bet.seed.commitment;
  const fail = { state: 'checked', commitmentOk, resultOk: false, paymentOk: false } as const;
  if (!isInstantEngine(engine)) return fail;
  const config = parseInstantConfig(engine, bet.config);
  if (config === null) return fail;

  let resultOk = false;
  if (engine === 'mines') {
    resultOk = await minesOk(bet, config as MinesConfig, serverSeed);
  } else {
    const draw = await drawerFor(serverSeed, engine, bet.seed.clientSeed, bet.seed.nonce);
    if (engine === 'coinflip') {
      const side = bet.params.side;
      if (side === 'pile' || side === 'face') {
        const r = resolveCoinflip(config as CoinflipConfig, { side: side }, draw);
        resultOk = canon(r.result) === canon(bet.result) && r.m100 === bet.m100;
      }
    } else if (engine === 'dice') {
      const r = resolveDice(config as DiceConfig, {}, draw);
      resultOk = canon(r.result) === canon(bet.result) && r.m100 === bet.m100;
    } else {
      const r = resolveWheel(config as WheelConfig, {}, draw);
      resultOk = canon(r.result) === canon(bet.result) && r.m100 === bet.m100;
    }
  }

  const expectedPayout = bet.status === 'WON' ? instantPayout(bet.stake, bet.m100) : null;
  const paymentOk = bet.payout === expectedPayout;
  return { state: 'checked', commitmentOk, resultOk, paymentOk };
}
