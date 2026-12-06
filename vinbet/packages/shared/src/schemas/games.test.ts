import * as v from 'valibot';
import { describe, expect, it } from 'vitest';
import { isKnownEngineType, isValidSlug } from '../games.ts';
import { Game, GameListResponse } from './games.ts';

const valid = {
  id: '6f1c2a3b-0000-4000-8000-000000000001',
  slug: 'pile-ou-face',
  name: 'Pile ou Face',
  tagline: 'Choisissez un côté, la pièce décide.',
  engineType: 'coinflip',
  status: 'coming_soon',
  thumbnailPath: null,
};

describe('schéma Game', () => {
  it('accepte un jeu valide, y compris un engineType inconnu', () => {
    expect(v.safeParse(Game, valid).success).toBe(true);
    expect(v.safeParse(Game, { ...valid, engineType: 'bingo' }).success).toBe(true);
  });
  it('refuse hidden, un champ inconnu et une vignette externe', () => {
    expect(v.safeParse(Game, { ...valid, status: 'hidden' }).success).toBe(false);
    expect(v.safeParse(Game, { ...valid, extra: 1 }).success).toBe(false);
    expect(
      v.safeParse(Game, { ...valid, thumbnailPath: 'https://evil.example/x.png' }).success,
    ).toBe(false);
    expect(v.safeParse(Game, { ...valid, thumbnailPath: '/games/envol.webp' }).success).toBe(true);
  });
  it('la liste exige nextCursor = null', () => {
    expect(v.safeParse(GameListResponse, { items: [valid], nextCursor: null }).success).toBe(true);
    expect(v.safeParse(GameListResponse, { items: [valid], nextCursor: 'x' }).success).toBe(false);
  });
});

describe('helpers du catalogue', () => {
  it('reconnaît les moteurs connus et seulement eux', () => {
    expect(isKnownEngineType('crash')).toBe(true);
    expect(isKnownEngineType('bingo')).toBe(false);
  });
  it.each(['envol', 'des-duel', 'a1'])('slug valide : %s', (s) => {
    expect(isValidSlug(s)).toBe(true);
  });
  it.each(['', 'a', 'Envol', 'a b', '../x', '-a', 'a-', 'a--b', 'x'.repeat(41)])(
    'slug invalide : %j',
    (s) => {
      expect(isValidSlug(s)).toBe(false);
    },
  );
});
