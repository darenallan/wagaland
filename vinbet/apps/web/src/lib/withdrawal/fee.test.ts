import { describe, expect, it } from 'vitest';
import { estimateFee } from './fee.ts';

describe('estimation des frais de retrait', () => {
  it('applique le pourcentage, arrondi au franc supérieur', () => {
    expect(estimateFee(10_000, { percent: 1.8, min: 0, cap: null })).toBe(180);
    expect(estimateFee(5_001, { percent: 1, min: 0, cap: null })).toBe(51);
  });
  it('respecte le minimum et le plafond', () => {
    expect(estimateFee(2_000, { percent: 1, min: 100, cap: null })).toBe(100);
    expect(estimateFee(500_000, { percent: 2, min: 0, cap: 5_000 })).toBe(5_000);
  });
  it('ne dépasse jamais le montant', () => {
    expect(estimateFee(2_000, { percent: 0, min: 9_999, cap: null })).toBe(2_000);
  });
  it('aucune estimation sans tarif ou sans montant valide', () => {
    expect(estimateFee(5_000, null)).toBeNull();
    expect(estimateFee(0, { percent: 1, min: 0, cap: null })).toBeNull();
    expect(estimateFee(1.5, { percent: 1, min: 0, cap: null })).toBeNull();
  });
});
