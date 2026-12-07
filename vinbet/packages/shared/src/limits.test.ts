import { describe, expect, it } from 'vitest';
import * as limits from './limits.ts';

describe('limites des dépôts (doc 08 § 1)', () => {
  it('valeurs validées par le porteur du projet', () => {
    expect(limits.DEPOSIT_MIN_XOF).toBe(2000);
    expect(limits.DEPOSIT_MAX_XOF).toBe(1_000_000);
    expect(limits.DEPOSIT_PENDING_TTL_MINUTES).toBe(60);
    expect(limits.DEPOSIT_EXPIRED_RECHECK_DAYS).toBe(7);
    expect(limits.DEPOSIT_MAX_OPEN).toBe(3);
    expect(limits.DEPOSIT_MAX_PER_HOUR_PER_USER).toBe(10);
    expect(limits.DEPOSIT_MAX_PER_HOUR_PER_PAYER).toBe(5);
    expect(limits.DEPOSIT_MAX_OTP_ATTEMPTS).toBe(3);
  });

  it('cohérence : min < max, entiers', () => {
    expect(limits.DEPOSIT_MIN_XOF).toBeLessThan(limits.DEPOSIT_MAX_XOF);
    expect(Number.isInteger(limits.DEPOSIT_MIN_XOF)).toBe(true);
    expect(Number.isInteger(limits.DEPOSIT_MAX_XOF)).toBe(true);
  });

  it('code OTP de paiement : 4 à 8 chiffres', () => {
    for (const ok of ['1234', '123456', '12345678'])
      expect(limits.PAYMENT_OTP_PATTERN.test(ok)).toBe(true);
    for (const ko of ['123', '123456789', '12a456', '', ' 123456', '123456\n'])
      expect(limits.PAYMENT_OTP_PATTERN.test(ko)).toBe(false);
  });
});
