import * as v from 'valibot';
import { PUBLIC_GAME_STATUSES } from '../games.ts';

/** Jeu du catalogue (doc 05 § 3 bis). `engineType` est une chaîne libre : le front ignore l'inconnu. */
export const Game = v.strictObject({
  id: v.pipe(v.string(), v.uuid()),
  slug: v.pipe(v.string(), v.regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/), v.minLength(2), v.maxLength(40)),
  name: v.pipe(v.string(), v.minLength(1), v.maxLength(60)),
  tagline: v.pipe(v.string(), v.minLength(1), v.maxLength(140)),
  engineType: v.pipe(v.string(), v.regex(/^[a-z][a-z0-9_]{1,29}$/)),
  status: v.picklist(PUBLIC_GAME_STATUSES),
  thumbnailPath: v.nullable(v.pipe(v.string(), v.regex(/^\/[A-Za-z0-9._/-]{1,200}$/))),
});
export type Game = v.InferOutput<typeof Game>;

export const GameListResponse = v.strictObject({
  items: v.array(Game),
  nextCursor: v.null(),
});
export type GameListResponse = v.InferOutput<typeof GameListResponse>;
