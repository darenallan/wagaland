import { describe, expect, it } from 'vitest';
import { initialOf } from './initial.ts';

describe('initialOf', () => {
  it.each([
    ['Envol', 'E'],
    ['  dés duel', 'D'],
    ['étoile', 'É'],
    ['🎲 Dés', '🎲'],
    ['', ''],
    ['   ', ''],
  ])('%j → %j', (name, expected) => {
    expect(initialOf(name)).toBe(expected);
  });
});
