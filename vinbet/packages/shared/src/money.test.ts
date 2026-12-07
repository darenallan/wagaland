import { describe, expect, it } from 'vitest';
import { addXof, assertXof, formatSignedXof, formatXof, isXof, parseBigint } from './money.ts';

describe('money', () => {
  it('accepte uniquement des entiers sûrs', () => {
    expect(isXof(5000)).toBe(true);
    expect(isXof(0)).toBe(true);
    expect(isXof(12.5)).toBe(false);
    expect(isXof(Number.NaN)).toBe(false);
    expect(isXof(Infinity)).toBe(false);
    expect(isXof('5000')).toBe(false);
    expect(isXof(Number.MAX_SAFE_INTEGER + 1)).toBe(false);
  });

  it('assertXof lève sur un flottant', () => {
    expect(() => assertXof(0.1 + 0.2)).toThrow(RangeError);
  });

  it('parseBigint convertit une chaîne bigint', () => {
    expect(parseBigint('5000')).toBe(5000);
    expect(parseBigint(42n)).toBe(42);
    expect(parseBigint('-300')).toBe(-300);
  });

  it('parseBigint lève au-delà de MAX_SAFE_INTEGER', () => {
    expect(() => parseBigint('9007199254740992')).toThrow(RangeError);
    expect(() => parseBigint(-9007199254740992n)).toThrow(RangeError);
    expect(parseBigint('9007199254740991')).toBe(Number.MAX_SAFE_INTEGER);
  });

  it('addXof lève en cas de dépassement', () => {
    expect(addXof(1000, 2500)).toBe(3500);
    expect(() => addXof(Number.MAX_SAFE_INTEGER, 1)).toThrow(RangeError);
  });

  it('formatXof sépare les milliers et suffixe FCFA', () => {
    expect(formatXof(12500).replace(/\s/g, ' ')).toBe('12 500 FCFA');
    expect(formatXof(0)).toBe('0 FCFA');
  });

  it('formatSignedXof : signe explicite, vrai signe moins, zéro sans signe', () => {
    const norm = (t: string) => t.replace(/\s/g, ' ');
    expect(norm(formatSignedXof(5000))).toBe('+5 000 FCFA');
    expect(norm(formatSignedXof(-1000))).toBe('\u22121 000 FCFA');
    expect(norm(formatSignedXof(0))).toBe('0 FCFA');
    expect(() => formatSignedXof(1.5)).toThrow(RangeError);
  });
});
