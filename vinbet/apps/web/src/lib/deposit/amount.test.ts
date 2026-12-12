import { describe, expect, it } from 'vitest';
import { AMOUNT_SHORTCUTS, amountProblem, parseAmountInput, shortcutsFor } from './amount.ts';

describe('parseAmountInput', () => {
  it.each([
    ['5000', 5000],
    ['5 000', 5000],
    ['5 000', 5000],
    ['5 000', 5000],
    [' 10 000 ', 10_000],
    ['0500', 500],
  ])('« %s » → %s', (text, expected) => {
    expect(parseAmountInput(text)).toBe(expected);
  });

  it.each(['', '  ', '5000.5', '5000,5', '-5000', '+5000', '5e3', 'abc', '5 0a0', '1234567890'])(
    '« %s » → null',
    (text) => {
      expect(parseAmountInput(text)).toBeNull();
    },
  );
});

describe('amountProblem (bornes fournies par l’API)', () => {
  it('dans la plage : aucun problème, bornes comprises', () => {
    expect(amountProblem('2000', 2000, 1_000_000)).toBeNull();
    expect(amountProblem('1 000 000', 2000, 1_000_000)).toBeNull();
  });
  it('hors plage du réseau (ex. 500 000 pour un plafond de 200 000)', () => {
    expect(amountProblem('1999', 2000, 1_000_000)).toBe('out_of_range');
    expect(amountProblem('1000001', 2000, 1_000_000)).toBe('out_of_range');
    expect(amountProblem('500000', 2000, 200_000)).toBe('out_of_range');
  });
  it('vide et invalide', () => {
    expect(amountProblem('', 2000, 10_000)).toBe('empty');
    expect(amountProblem('   ', 2000, 10_000)).toBe('empty');
    expect(amountProblem('12,5', 2000, 10_000)).toBe('invalid');
  });
});

describe('shortcutsFor', () => {
  it('filtre les raccourcis par la plage du réseau', () => {
    expect(shortcutsFor(2000, 1_000_000)).toEqual([...AMOUNT_SHORTCUTS]);
    expect(shortcutsFor(5000, 20_000)).toEqual([5000, 10_000]);
    expect(shortcutsFor(60_000, 90_000)).toEqual([]);
  });
});
