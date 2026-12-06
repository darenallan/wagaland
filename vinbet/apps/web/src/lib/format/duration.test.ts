import { describe, expect, it } from 'vitest';
import { formatWait } from './duration.ts';

describe('formatWait', () => {
  it.each([
    [0, '1 s'],
    [41, '41 s'],
    [60, '1 min'],
    [61, '2 min'],
    [300, '5 min'],
    [900, '15 min'],
    [3599, '60 min'],
    [3600, '1 h'],
    [3601, '2 h'],
  ])('%i s → %s', (seconds, expected) => {
    expect(formatWait(seconds)).toBe(expected);
  });
});
