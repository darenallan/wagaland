import * as v from 'valibot';

/**
 * Configuration d'Envol (`games.config`, doc 09 § 3 et doc 10/envol § 10). Entiers uniquement.
 * Une valeur invalide arrête le jeu : jamais de valeur par défaut silencieuse.
 */
const int = (min: number, max: number) =>
  v.pipe(v.number(), v.safeInteger(), v.minValue(min), v.maxValue(max));

export const CrashConfig = v.pipe(
  v.strictObject({
    minBet: int(1, 1_000_000_000),
    maxBet: int(1, 1_000_000_000),
    maxPayout: int(1, 1_000_000_000_000),
    rtpBp: int(5_000, 9_990),
    capM100: int(200, 1_000_000),
    bettingMs: int(5_000, 30_000),
    endedMs: int(3_000, 15_000),
    rateMicro: int(20, 200),
    minAutoCashoutM100: int(101, 1_000),
  }),
  v.check((c) => c.minBet <= c.maxBet, 'minBet > maxBet'),
  v.check((c) => c.maxPayout >= c.maxBet, 'maxPayout < maxBet'),
  v.check((c) => c.minAutoCashoutM100 <= c.capM100, 'minAutoCashoutM100 > capM100'),
);
export type CrashConfig = v.InferOutput<typeof CrashConfig>;

export function parseCrashConfig(raw: unknown): CrashConfig | null {
  const parsed = v.safeParse(CrashConfig, raw);
  return parsed.success ? parsed.output : null;
}
