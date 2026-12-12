import * as v from 'valibot';
import { describe, expect, it } from 'vitest';
import { OtpStartBody, OtpVerifyBody, ProfileBody } from './auth.ts';

const ok = (schema: v.GenericSchema, value: unknown) => v.safeParse(schema, value).success;

describe('OtpStartBody', () => {
  const base = { country: 'BF', phone: '70 12 34 56', turnstileToken: 't' };
  it('accepte le corps nominal et refuse les champs inconnus', () => {
    expect(ok(OtpStartBody, base)).toBe(true);
    expect(ok(OtpStartBody, { ...base, extra: 1 })).toBe(false);
  });
  it('refuse un pays hors liste, un numéro vide ou trop long, un jeton vide', () => {
    expect(ok(OtpStartBody, { ...base, country: 'FR' })).toBe(false);
    expect(ok(OtpStartBody, { ...base, phone: '' })).toBe(false);
    expect(ok(OtpStartBody, { ...base, phone: '1'.repeat(26) })).toBe(false);
    expect(ok(OtpStartBody, { ...base, turnstileToken: '' })).toBe(false);
  });
});

describe('OtpVerifyBody', () => {
  const id = '6f1c2b0e-2d0f-4a53-9d51-5b2f0d4c9a11';
  it('exige exactement 6 chiffres', () => {
    expect(ok(OtpVerifyBody, { challengeId: id, code: '482913' })).toBe(true);
    expect(ok(OtpVerifyBody, { challengeId: id, code: '000123' })).toBe(true);
    for (const code of ['12345', '1234567', 'abcdef', '12 345', '12345a', ' 12345']) {
      expect(ok(OtpVerifyBody, { challengeId: id, code }), code).toBe(false);
    }
  });
  it('exige un UUID', () => {
    expect(ok(OtpVerifyBody, { challengeId: 'nope', code: '482913' })).toBe(false);
  });
});

describe('ProfileBody', () => {
  const parse = (firstName: string, lastName: string) =>
    v.safeParse(ProfileBody, { firstName, lastName });
  it('normalise (trim, NFC) : "  Awa " / "Traoré"', () => {
    const r = parse('  Awa ', 'Traoré'); // é décomposé
    expect(r.success && r.output).toEqual({ firstName: 'Awa', lastName: 'Traoré' });
  });
  it('accepte tirets, apostrophes et espaces internes', () => {
    for (const n of ['Jean-Pierre', "N'Guessan", 'Ouédraogo', 'Marie Claire', 'D’Almeida']) {
      expect(parse(n, 'X').success, n).toBe(true);
    }
  });
  it('refuse chiffres, symboles, vide, 61 caractères', () => {
    for (const n of ['Awa2', 'A@wa', '', '   ', '-Awa', 'Awa-', 'a'.repeat(61)]) {
      expect(parse(n, 'Traoré').success, n).toBe(false);
    }
    expect(parse('a'.repeat(60), 'Traoré').success).toBe(true);
  });
});
