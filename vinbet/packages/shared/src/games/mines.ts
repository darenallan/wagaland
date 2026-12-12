import type { Draw } from './draw.ts';
import { instantPayout, minesM100, type MinesConfig } from './instant-config.ts';

/** Chasse au trésor (doc 10/chasse-au-tresor § 2). */

/** Disposition des pièges : Fisher–Yates partiel (`i` de 0 à m−1, `j = i + drawInt(N − i)`), ordre du tirage. */
export function minesLayout(cells: number, mines: number, draw: Draw): number[] {
  if (!Number.isSafeInteger(mines) || mines < 1 || mines >= cells) throw new RangeError('pièges');
  const a = Array.from({ length: cells }, (_, i) => i);
  for (let i = 0; i < mines; i += 1) {
    const j = i + draw(cells - i);
    const t = a[i] ?? 0;
    a[i] = a[j] ?? 0;
    a[j] = t;
  }
  return a.slice(0, mines);
}

/** Multiplicateurs `m100(k, m)` pour `k = 1 … cells − m` (index `k − 1`). */
export function minesTable(config: MinesConfig, mines: number): number[] {
  return Array.from({ length: config.cells - mines }, (_, i) =>
    minesM100(config.cells, mines, i + 1, config.rtpBp),
  );
}

export interface MinesState {
  readonly picks: readonly number[];
  readonly currentM100: number;
  readonly currentPayout: number;
  /** Multiplicateur du palier suivant, `null` si la partie doit se terminer (plafond ou grille complète). */
  readonly nextM100: number | null;
  readonly canCashOut: boolean;
  /** Encaissement AUTOMATIQUE dû : plafond de paiement atteint au palier suivant, ou toutes les cases sûres trouvées. */
  readonly mustCashOut: boolean;
}

/**
 * Vue d'une partie après `picks.length` trésors. Règle du plafond (doc 10/chasse-au-tresor § 2) : si le palier
 * suivant dépasserait `maxPayout`, ou si toutes les cases sûres sont trouvées, l'encaissement est automatique
 * au palier atteint (aucun paiement n'est tronqué).
 */
export function minesState(
  config: MinesConfig,
  stake: number,
  mines: number,
  picks: readonly number[],
): MinesState {
  const k = picks.length;
  const safeTotal = config.cells - mines;
  const currentM100 = k === 0 ? 100 : minesM100(config.cells, mines, k, config.rtpBp);
  const currentPayout = instantPayout(stake, currentM100);
  let nextM100: number | null = null;
  if (k < safeTotal) {
    const next = minesM100(config.cells, mines, k + 1, config.rtpBp);
    if (instantPayout(stake, next) <= config.maxPayout) nextM100 = next;
  }
  return {
    picks,
    currentM100,
    currentPayout,
    nextM100,
    canCashOut: k >= 1,
    mustCashOut: k >= 1 && nextM100 === null,
  };
}

/** Le premier pas doit rester payable (sinon `bet_out_of_range` à l'ouverture). */
export function minesOpenable(config: MinesConfig, stake: number, mines: number): boolean {
  return (
    config.mineChoices.includes(mines) &&
    instantPayout(stake, minesM100(config.cells, mines, 1, config.rtpBp)) <= config.maxPayout
  );
}
