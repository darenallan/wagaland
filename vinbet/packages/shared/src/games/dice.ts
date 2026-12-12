import type { Draw } from './draw.ts';
import type { DiceConfig } from './instant-config.ts';

/** Dés Duel (doc 10/des-duel § 2) : ordre des tirages joueur d1, d2, banque d1, d2 (`drawInt(6) + 1`). */
export type DiceOutcome = 'win' | 'tie' | 'lose';

export interface DiceResult {
  readonly player: readonly [number, number];
  readonly bank: readonly [number, number];
  readonly outcome: DiceOutcome;
}

export function resolveDice(
  config: DiceConfig,
  _params: Record<string, never>,
  draw: Draw,
): { readonly m100: number; readonly result: DiceResult } {
  const d1 = draw(6) + 1;
  const d2 = draw(6) + 1;
  const b1 = draw(6) + 1;
  const b2 = draw(6) + 1;
  const p = d1 + d2;
  const b = b1 + b2;
  const outcome: DiceOutcome = p > b ? 'win' : p === b ? 'tie' : 'lose';
  const m100 = outcome === 'win' ? config.winM100 : outcome === 'tie' ? config.tieM100 : 0;
  return { m100, result: { player: [d1, d2], bank: [b1, b2], outcome } };
}
