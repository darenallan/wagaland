import * as v from 'valibot';

/**
 * Configuration des jeux instantanés (`games.config`, doc 09 §§ 3 et 14.4). Entiers uniquement.
 * Une valeur invalide arrête le jeu : jamais de valeur par défaut silencieuse. Le RTP théorique EXACT est
 * recalculé à chaque lecture (rationnels, entiers) : il ne doit jamais dépasser `rtpBp` (la banque ne doit pas
 * être désavantagée par une faute de frappe) ni tomber sous `rtpBp − tolérance`.
 */

const int = (min: number, max: number) =>
  v.pipe(v.number(), v.safeInteger(), v.minValue(min), v.maxValue(max));

/** Tolérance du RTP exact sous `rtpBp`, en points de base (doc 09 § 14.4). */
export const RTP_TOLERANCE_BP = 50;
export const MINES_RTP_TOLERANCE_BP = 100;
/** Plus grand multiplicateur stockable (colonne `integer`). */
export const MAX_STORED_M100 = 2_000_000_000;

const baseShape = {
  minBet: int(1, 1_000_000_000),
  maxBet: int(1, 1_000_000_000),
  maxPayout: int(1, 1_000_000_000_000),
  rtpBp: int(5_000, 9_990),
};
interface Base {
  minBet: number;
  maxBet: number;
  maxPayout: number;
  rtpBp: number;
}
const baseChecks = (c: Base): boolean => c.minBet <= c.maxBet && c.maxPayout >= c.maxBet;

/** RTP exact dans `[rtpBp − tol, rtpBp]` : `num / den` en points de base. */
export function rtpWithin(num: bigint, den: bigint, rtpBp: number, tolBp: number): boolean {
  return num <= BigInt(rtpBp) * den && num >= BigInt(rtpBp - tolBp) * den;
}

/** Mise maximale effective : on refuse la mise plutôt que de tronquer un paiement (doc 09 § 14.4). */
export function effectiveMaxBet(c: Base, maxM100: number): number {
  if (maxM100 < 1) return c.maxBet;
  return Math.min(c.maxBet, Number((BigInt(c.maxPayout) * 100n) / BigInt(maxM100)));
}

/** Paiement `⌊ S × m100 / 100 ⌋`, exact (BigInt). */
export function instantPayout(stake: number, m100: number): number {
  return Number((BigInt(stake) * BigInt(m100)) / 100n);
}

// --- Pile ou Face -------------------------------------------------------------------------------------

export const CoinflipConfig = v.pipe(
  v.strictObject({ ...baseShape, winM100: int(101, 199) }),
  v.check((c) => baseChecks(c), 'bornes de mise ou de paiement incohérentes'),
  // P(gagné) = 1/2 : RTP = winM100 / 200 → en points de base : winM100 × 50 (entier).
  v.check(
    (c) => rtpWithin(BigInt(c.winM100) * 50n, 1n, c.rtpBp, RTP_TOLERANCE_BP),
    'RTP hors tolérance',
  ),
  v.check((c) => effectiveMaxBet(c, c.winM100) >= c.minBet, 'mise maximale effective < minBet'),
);
export type CoinflipConfig = v.InferOutput<typeof CoinflipConfig>;

// --- Dés Duel (2d6 contre 2d6 : 575 victoires, 146 égalités, 575 défaites sur 1 296) --------------------------

export const DICE_WIN_COUNT = 575n;
export const DICE_TIE_COUNT = 146n;
export const DICE_TOTAL = 1296n;

export const DiceConfig = v.pipe(
  v.strictObject({ ...baseShape, winM100: int(101, 400), tieM100: int(0, 100) }),
  v.check((c) => baseChecks(c), 'bornes de mise ou de paiement incohérentes'),
  v.check(
    (c) =>
      rtpWithin(
        (DICE_WIN_COUNT * BigInt(c.winM100) + DICE_TIE_COUNT * BigInt(c.tieM100)) * 100n,
        DICE_TOTAL,
        c.rtpBp,
        RTP_TOLERANCE_BP,
      ),
    'RTP hors tolérance',
  ),
  v.check(
    (c) => effectiveMaxBet(c, Math.max(c.winM100, c.tieM100)) >= c.minBet,
    'mise maximale effective < minBet',
  ),
);
export type DiceConfig = v.InferOutput<typeof DiceConfig>;

// --- La Roue ------------------------------------------------------------------------------------------

export const WheelConfig = v.pipe(
  v.strictObject({
    ...baseShape,
    segments: v.pipe(v.array(int(0, 10_000)), v.minLength(8), v.maxLength(100)),
  }),
  v.check((c) => baseChecks(c), 'bornes de mise ou de paiement incohérentes'),
  v.check((c) => c.segments.includes(0), 'au moins un segment perdant'),
  v.check((c) => {
    const sum = c.segments.reduce((a, b) => a + BigInt(b), 0n);
    return rtpWithin(sum * 100n, BigInt(c.segments.length), c.rtpBp, RTP_TOLERANCE_BP);
  }, 'RTP hors tolérance'),
  v.check(
    (c) => effectiveMaxBet(c, Math.max(...c.segments)) >= c.minBet,
    'mise maximale effective < minBet',
  ),
);
export type WheelConfig = v.InferOutput<typeof WheelConfig>;

// --- Chasse au trésor ---------------------------------------------------------------------------------

export function binom(n: number, k: number): bigint {
  if (k < 0 || k > n) return 0n;
  let r = 1n;
  const kk = Math.min(k, n - k);
  for (let i = 1; i <= kk; i += 1) r = (r * BigInt(n - kk + i)) / BigInt(i);
  return r;
}

/** `m100(k, m) = ⌊ rtpBp × C(N, k) / (100 × C(N − m, k)) ⌋` (doc 10/chasse-au-tresor § 2). */
export function minesM100(cells: number, mines: number, k: number, rtpBp: number): number {
  const num = BigInt(rtpBp) * binom(cells, k);
  const den = 100n * binom(cells - mines, k);
  if (den === 0n) throw new RangeError('palier impossible');
  return Number(num / den);
}

const MinesShape = v.strictObject({
  ...baseShape,
  cells: int(9, 49),
  columns: int(3, 7),
  mineChoices: v.pipe(v.array(int(1, 48)), v.minLength(1), v.maxLength(6)),
  defaultMines: int(1, 48),
  openTtlMs: int(300_000, 86_400_000),
});

function minesPaliersOk(c: v.InferOutput<typeof MinesShape>): boolean {
  for (const m of c.mineChoices) {
    if (m >= c.cells) return false;
    for (let k = 1; k <= c.cells - m; k += 1) {
      const m100 = minesM100(c.cells, m, k, c.rtpBp);
      if (m100 < 101 || m100 >= MAX_STORED_M100) return false;
      // RTP exact du palier : 100 × m100 × C(N − m, k) / C(N, k) (points de base).
      const num = 100n * BigInt(m100) * binom(c.cells - m, k);
      if (!rtpWithin(num, binom(c.cells, k), c.rtpBp, MINES_RTP_TOLERANCE_BP)) return false;
    }
  }
  return true;
}

export const MinesConfig = v.pipe(
  MinesShape,
  v.check((c) => baseChecks(c), 'bornes de mise ou de paiement incohérentes'),
  v.check((c) => c.cells % c.columns === 0, 'grille incohérente'),
  v.check(
    (c) =>
      new Set(c.mineChoices).size === c.mineChoices.length &&
      c.mineChoices.every((m) => m < c.cells),
    'choix de pièges invalides',
  ),
  v.check((c) => c.mineChoices.includes(c.defaultMines), 'defaultMines hors choix'),
  v.check(minesPaliersOk, 'paliers hors tolérance'),
  // Le premier pas doit rester payable pour la mise minimale.
  v.check(
    (c) =>
      c.mineChoices.every(
        (m) => m < c.cells && effectiveMaxBet(c, minesM100(c.cells, m, 1, c.rtpBp)) >= c.minBet,
      ),
    'mise maximale effective < minBet',
  ),
);
export type MinesConfig = v.InferOutput<typeof MinesConfig>;

const MINES_CACHE = new Map<string, MinesConfig | null>();

export function parseCoinflipConfig(raw: unknown): CoinflipConfig | null {
  const r = v.safeParse(CoinflipConfig, raw);
  return r.success ? r.output : null;
}
export function parseDiceConfig(raw: unknown): DiceConfig | null {
  const r = v.safeParse(DiceConfig, raw);
  return r.success ? r.output : null;
}
export function parseWheelConfig(raw: unknown): WheelConfig | null {
  const r = v.safeParse(WheelConfig, raw);
  return r.success ? r.output : null;
}
/** Validation lourde (tous les paliers) : mémorisée par contenu. */
export function parseMinesConfig(raw: unknown): MinesConfig | null {
  const key = JSON.stringify(raw);
  if (MINES_CACHE.has(key)) return MINES_CACHE.get(key) ?? null;
  const r = v.safeParse(MinesConfig, raw);
  const out = r.success ? r.output : null;
  if (MINES_CACHE.size >= 16) MINES_CACHE.clear();
  MINES_CACHE.set(key, out);
  return out;
}

export type InstantConfig = CoinflipConfig | DiceConfig | WheelConfig | MinesConfig;

/** Moteurs instantanés connus (les autres : repli « indisponible »). */
export const INSTANT_ENGINES = ['coinflip', 'dice', 'wheel', 'mines'] as const;
export type InstantEngineType = (typeof INSTANT_ENGINES)[number];

export function isInstantEngine(value: string): value is InstantEngineType {
  return (INSTANT_ENGINES as readonly string[]).includes(value);
}

export function parseInstantConfig(engine: InstantEngineType, raw: unknown): InstantConfig | null {
  switch (engine) {
    case 'coinflip':
      return parseCoinflipConfig(raw);
    case 'dice':
      return parseDiceConfig(raw);
    case 'wheel':
      return parseWheelConfig(raw);
    case 'mines':
      return parseMinesConfig(raw);
  }
}

/** Plus grand multiplicateur atteignable en UN pari (mines : par nombre de pièges, au premier pas). */
export function maxM100Of(
  engine: InstantEngineType,
  config: InstantConfig,
  mines?: number,
): number {
  switch (engine) {
    case 'coinflip':
      return (config as CoinflipConfig).winM100;
    case 'dice':
      return Math.max((config as DiceConfig).winM100, (config as DiceConfig).tieM100);
    case 'wheel':
      return Math.max(...(config as WheelConfig).segments);
    case 'mines': {
      const c = config as MinesConfig;
      return minesM100(c.cells, mines ?? c.defaultMines, 1, c.rtpBp);
    }
  }
}
