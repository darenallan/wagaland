import * as v from 'valibot';

/** Manche terminée, publique (doc 05 § 3 sexies) : aucune donnée de joueur. */
export const Round = v.strictObject({
  id: v.pipe(v.string(), v.uuid()),
  nonce: v.pipe(v.number(), v.safeInteger(), v.minValue(1)),
  commitment: v.pipe(v.string(), v.regex(/^[0-9a-f]{64}$/)),
  serverSeed: v.pipe(v.string(), v.regex(/^[0-9a-f]{64}$/)),
  resultM100: v.pipe(v.number(), v.safeInteger(), v.minValue(100)),
  rtpBp: v.pipe(v.number(), v.safeInteger()),
  capM100: v.pipe(v.number(), v.safeInteger()),
  endedAt: v.pipe(v.string(), v.isoTimestamp()),
});
export type Round = v.InferOutput<typeof Round>;

export const RoundList = v.strictObject({ items: v.array(Round) });
export type RoundList = v.InferOutput<typeof RoundList>;
