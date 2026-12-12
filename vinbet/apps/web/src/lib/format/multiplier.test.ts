import { describe, expect, it } from 'vitest';
import { formatM100, parseMultiplierInput } from './multiplier.ts';

describe('formatM100', () => {
  it.each([
    [100, '1,00'],
    [101, '1,01'],
    [133, '1,33'],
    [250, '2,50'],
    [1000, '10,00'],
    [100_000, '1000,00'],
  ])('%i → %s', (m, expected) => {
    expect(formatM100(m)).toBe(expected);
  });
});

describe('parseMultiplierInput', () => {
  it.each([
    ['2', 200],
    ['2,5', 250],
    ['2.75', 275],
    ['×3', 300],
    [' 1,01 ', 101],
    ['1000', 100_000],
  ])('%j → %i', (text, expected) => {
    expect(parseMultiplierInput(text)).toBe(expected);
  });
  it.each(['', 'abc', '2,555', '-2', '1e3', '2,', ',5', '12345'])('%j → null', (text) => {
    expect(parseMultiplierInput(text)).toBeNull();
  });
});
