import { describe, expect, it } from 'vitest';
import { ceilSaspayAmount, floorSaspayAmount, fromSaspayAmount, toSaspayAmount } from './amount.ts';

describe('toSaspayAmount', () => {
  it('entier XOF → chaîne décimale', () => {
    expect(toSaspayAmount(2000)).toBe('2000.00');
    expect(toSaspayAmount(1_000_000)).toBe('1000000.00');
  });
  it.each([0, -1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 2])('refuse %s', (value) => {
    expect(() => toSaspayAmount(value)).toThrow(RangeError);
  });
});

describe('fromSaspayAmount', () => {
  it.each([
    ['2000.00', 2000],
    ['2000', 2000],
    ['2000.000000', 2000],
    [' 5000.00 ', 5000],
  ])('%s → %s', (raw, expected) => {
    expect(fromSaspayAmount(raw)).toBe(expected);
  });
  it.each(['2000.50', '2000.01', '-5.00', '1e3', 'abc', '', '1,5', '9999999999999999.00'])(
    'anomalie : %s → null',
    (raw) => {
      expect(fromSaspayAmount(raw)).toBeNull();
    },
  );
  it('refuse tout ce qui n’est pas une chaîne (un flottant JSON est une anomalie)', () => {
    expect(fromSaspayAmount(2000)).toBeNull();
    expect(fromSaspayAmount(null)).toBeNull();
    expect(fromSaspayAmount(undefined)).toBeNull();
  });
});

describe('bornes de paliers', () => {
  it('minimum arrondi vers le haut, maximum vers le bas', () => {
    expect(ceilSaspayAmount('1000.00')).toBe(1000);
    expect(ceilSaspayAmount('1000.01')).toBe(1001);
    expect(floorSaspayAmount('2000000.99')).toBe(2_000_000);
    expect(ceilSaspayAmount(null)).toBeNull();
    expect(floorSaspayAmount('abc')).toBeNull();
  });
});
