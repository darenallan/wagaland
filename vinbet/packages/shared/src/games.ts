/**
 * Catalogue des jeux (doc 05 § 3 bis). Les jeux eux-mêmes vivent EN BASE : ce fichier ne contient
 * aucun nom de jeu. `ENGINE_TYPES` liste seulement les moteurs que le code sait (ou saura) charger ;
 * un `engineType` hors liste est toléré partout (repli « Bientôt disponible »).
 */
export const ENGINE_TYPES = ['crash', 'dice', 'wheel', 'coinflip', 'mines'] as const;
export type EngineType = (typeof ENGINE_TYPES)[number];

export function isKnownEngineType(value: string): value is EngineType {
  return (ENGINE_TYPES as readonly string[]).includes(value);
}

/** Statuts exposés par l'API (`hidden` n'est jamais renvoyé). */
export const PUBLIC_GAME_STATUSES = ['coming_soon', 'live', 'maintenance'] as const;
export type PublicGameStatus = (typeof PUBLIC_GAME_STATUSES)[number];

export const SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function isValidSlug(value: string): boolean {
  return value.length >= 2 && value.length <= 40 && SLUG_PATTERN.test(value);
}
