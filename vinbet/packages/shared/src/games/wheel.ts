import type { Draw } from './draw.ts';
import type { WheelConfig } from './instant-config.ts';

/** La Roue (doc 10/la-roue § 2) : `index = drawInt(N)`, multiplicateur = `segments[index]`. */
export interface WheelResult {
  readonly index: number;
  readonly m100: number;
}

export function resolveWheel(
  config: WheelConfig,
  _params: Record<string, never>,
  draw: Draw,
): { readonly m100: number; readonly result: WheelResult } {
  const index = draw(config.segments.length);
  const m100 = config.segments[index] ?? 0;
  return { m100, result: { index, m100 } };
}

/** Table des gains publique : multiplicateur, nombre de segments, probabilité (points de base sur 10 000). */
export function wheelTable(
  segments: readonly number[],
): { m100: number; count: number; probabilityBp: number }[] {
  const counts = new Map<number, number>();
  for (const m of segments) counts.set(m, (counts.get(m) ?? 0) + 1);
  return [...counts.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([m100, count]) => ({
      m100,
      count,
      probabilityBp: Math.round((count * 10_000) / segments.length),
    }));
}
