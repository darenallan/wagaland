import * as v from 'valibot';
import { CLIENT_SEED_PATTERN } from '../games/draw.ts';
import { PUBLIC_GAME_STATUSES } from '../games.ts';

/**
 * Jeux instantanés (L7, doc 05 § 3 septies). Tout corps est un `strictObject` : aucun champ inconnu
 * (ni résultat, ni paiement, ni nonce, ni joueur) n'est accepté du client.
 */

const int = v.pipe(v.number(), v.safeInteger());
/** Mise : entier ≥ 1 (les bornes réelles viennent de `games.config` : `bet_out_of_range`). */
export const Stake = v.pipe(int, v.minValue(1));

export const CoinflipBetBody = v.strictObject({ stake: Stake, side: v.picklist(['pile', 'face']) });
export const PlainBetBody = v.strictObject({ stake: Stake });
export const MinesOpenBody = v.strictObject({ stake: Stake, mines: int });
export const MinesRevealBody = v.strictObject({ cell: int });
export const EmptyBody = v.strictObject({});

export const ClientSeed = v.pipe(v.string(), v.regex(CLIENT_SEED_PATTERN));
export const ClientSeedBody = v.strictObject({ clientSeed: ClientSeed });
export const RotateSeedBody = v.strictObject({ clientSeed: v.optional(ClientSeed) });

const hex64 = v.pipe(v.string(), v.regex(/^[0-9a-f]{64}$/));
const json = v.record(v.string(), v.unknown());

export const SeedInfo = v.strictObject({
  index: v.pipe(int, v.minValue(1)),
  commitment: hex64,
  clientSeed: ClientSeed,
  nextNonce: v.pipe(int, v.minValue(1)),
  hasOpenBet: v.boolean(),
});
export type SeedInfo = v.InferOutput<typeof SeedInfo>;

export const RotateSeedResult = v.strictObject({
  revealed: v.strictObject({
    index: v.pipe(int, v.minValue(1)),
    serverSeed: hex64,
    commitment: hex64,
    clientSeed: ClientSeed,
    bets: v.pipe(int, v.minValue(0)),
  }),
  current: SeedInfo,
});
export type RotateSeedResult = v.InferOutput<typeof RotateSeedResult>;

export const BetSeed = v.strictObject({
  index: v.pipe(int, v.minValue(1)),
  commitment: hex64,
  clientSeed: ClientSeed,
  nonce: v.pipe(int, v.minValue(1)),
  /** Graine serveur de la paire : `null` tant que la paire est active (révélée par rotation seulement). */
  revealedSeed: v.nullable(hex64),
});
export type BetSeed = v.InferOutput<typeof BetSeed>;

const gameSlug = v.pipe(v.string(), v.regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/));
const iso = v.pipe(v.string(), v.isoTimestamp());

/** Pari instantané terminé. `config` : instantané utile à la vérification (présent dans l'historique). */
export const Bet = v.strictObject({
  id: v.pipe(v.string(), v.uuid()),
  game: gameSlug,
  status: v.picklist(['WON', 'LOST', 'REFUNDED']),
  stake: v.pipe(int, v.minValue(1)),
  payout: v.nullable(v.pipe(int, v.minValue(1))),
  m100: v.pipe(int, v.minValue(0)),
  params: json,
  result: json,
  seed: BetSeed,
  config: v.optional(json),
  createdAt: iso,
});
export type Bet = v.InferOutput<typeof Bet>;

export const MinesState = v.strictObject({
  picks: v.array(v.pipe(int, v.minValue(0))),
  currentM100: v.pipe(int, v.minValue(100)),
  currentPayout: v.pipe(int, v.minValue(1)),
  nextM100: v.nullable(v.pipe(int, v.minValue(101))),
  canCashOut: v.boolean(),
});
export type MinesState = v.InferOutput<typeof MinesState>;

/** Partie ouverte (Chasse au trésor) : AUCUNE information sur les pièges. */
export const OpenBet = v.strictObject({
  id: v.pipe(v.string(), v.uuid()),
  game: gameSlug,
  status: v.literal('PLACED'),
  stake: v.pipe(int, v.minValue(1)),
  params: v.strictObject({ mines: v.pipe(int, v.minValue(1)) }),
  state: MinesState,
  seed: BetSeed,
  createdAt: iso,
});
export type OpenBet = v.InferOutput<typeof OpenBet>;

export const OpenBetResponse = v.strictObject({ bet: v.nullable(OpenBet) });
export type OpenBetResponse = v.InferOutput<typeof OpenBetResponse>;
/** Réponse d'une action de partie : ouverte, ou terminée. */
export const MinesActionResponse = v.union([OpenBet, Bet]);
export type MinesActionResponse = v.InferOutput<typeof MinesActionResponse>;

export const BetList = v.strictObject({ items: v.array(Bet), nextCursor: v.nullable(v.string()) });
export type BetList = v.InferOutput<typeof BetList>;

export const Rules = v.strictObject({
  engineType: v.picklist(['coinflip', 'dice', 'wheel', 'mines']),
  status: v.picklist(PUBLIC_GAME_STATUSES),
  limits: v.strictObject({ minBet: Stake, maxBet: Stake, maxPayout: Stake }),
  rtpBp: v.pipe(int, v.minValue(1)),
  rules: json,
});
export type Rules = v.InferOutput<typeof Rules>;

// --- Règles propres à chaque moteur (`Rules.rules`, doc 05 § 3 septies) --------------------------------------

export const CoinflipRules = v.strictObject({ winM100: int });
export const DiceRules = v.strictObject({
  winM100: int,
  tieM100: int,
  dice: v.pipe(int, v.minValue(1)),
  faces: v.pipe(int, v.minValue(2)),
});
export const WheelRules = v.strictObject({
  segments: v.array(int),
  table: v.array(
    v.strictObject({ m100: int, count: v.pipe(int, v.minValue(1)), probabilityBp: int }),
  ),
});
export const MinesRules = v.strictObject({
  cells: v.pipe(int, v.minValue(1)),
  columns: v.pipe(int, v.minValue(1)),
  mineChoices: v.array(v.pipe(int, v.minValue(1))),
  defaultMines: v.pipe(int, v.minValue(1)),
  openTtlMs: v.pipe(int, v.minValue(1)),
  /** Multiplicateurs (centièmes) par palier, clé = nombre de pièges. */
  table: v.record(v.string(), v.array(int)),
  /** Mise maximale effective, clé = nombre de pièges. */
  maxBet: v.record(v.string(), int),
});
export type CoinflipRules = v.InferOutput<typeof CoinflipRules>;
export type DiceRules = v.InferOutput<typeof DiceRules>;
export type WheelRules = v.InferOutput<typeof WheelRules>;
export type MinesRules = v.InferOutput<typeof MinesRules>;
