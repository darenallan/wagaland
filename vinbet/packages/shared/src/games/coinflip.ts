import type { Draw } from './draw.ts';
import type { CoinflipConfig } from './instant-config.ts';

/** Pile ou Face (doc 10/pile-ou-face § 2) : un tirage `drawInt(2)` ; 0 → « pile », 1 → « face ». */
export const SIDES = ['pile', 'face'] as const;
export type Side = (typeof SIDES)[number];

export interface CoinflipResult {
  readonly side: Side;
}

export function resolveCoinflip(
  config: CoinflipConfig,
  params: { readonly side: Side },
  draw: Draw,
): { readonly m100: number; readonly result: CoinflipResult } {
  const side: Side = draw(2) === 0 ? 'pile' : 'face';
  return { m100: side === params.side ? config.winM100 : 0, result: { side } };
}
