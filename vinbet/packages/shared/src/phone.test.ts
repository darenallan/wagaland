import { describe, expect, it } from 'vitest';
import { COUNTRIES } from './countries.ts';
import { maskE164, validatePhone } from './phone.ts';

describe('validatePhone — critères du doc 03 § 6', () => {
  it('chaque exampleNational est un mobile valide, avec le bon pays et un E.164', () => {
    for (const c of COUNTRIES) {
      const r = validatePhone(c.iso2, c.exampleNational);
      expect(r, c.iso2).toEqual({
        ok: true,
        e164: `+${c.callingCode}${c.exampleNational}`,
        country: c.iso2,
      });
    }
  });

  it('tolère espaces, tirets, parenthèses, +indicatif et 00indicatif', () => {
    expect(validatePhone('BF', '70 12 34 56')).toMatchObject({ ok: true, e164: '+22670123456' });
    expect(validatePhone('BF', '70-12-34-56')).toMatchObject({ ok: true, e164: '+22670123456' });
    expect(validatePhone('BF', '+226 70 12 34 56')).toMatchObject({
      ok: true,
      e164: '+22670123456',
    });
    expect(validatePhone('BF', '0022670123456')).toMatchObject({ ok: true, e164: '+22670123456' });
  });

  it('BJ + 97505050 (ancien format à 8 chiffres) → phone_invalid avec l’aide « ajoutez 01 »', () => {
    expect(validatePhone('BJ', '97505050')).toEqual({
      ok: false,
      code: 'phone_invalid',
      hint: 'bj_add_01',
    });
  });

  it('BF + +225 01 23 45 67 89 → le pays du NUMÉRO est retenu (CI)', () => {
    expect(validatePhone('BF', '+225 01 23 45 67 89')).toMatchObject({ ok: true, country: 'CI' });
  });

  it('+33… et +234… → country_not_supported, valides ou non', () => {
    for (const n of ['+33 6 12 34 56 78', '+234 802 123 4567', '+234 12', '+1 202 555 0100']) {
      expect(validatePhone('BF', n), n).toEqual({ ok: false, code: 'country_not_supported' });
    }
  });

  it('pays choisi hors liste → country_not_supported', () => {
    for (const c of ['FR', 'NG', 'bf', '', 'XX']) {
      expect(validatePhone(c, '70123456')).toEqual({ ok: false, code: 'country_not_supported' });
    }
  });

  it('numéros invalides → phone_invalid', () => {
    for (const n of ['', 'abc', '1234', '70 12 34', '70 12 34 56 78 90']) {
      expect(validatePhone('BF', n), n).toMatchObject({ ok: false, code: 'phone_invalid' });
    }
  });

  it('numéro fixe → phone_not_mobile (exemple fixe du Burkina Faso)', () => {
    expect(validatePhone('BF', '25 30 00 00')).toMatchObject({
      ok: false,
      code: 'phone_not_mobile',
    });
  });

  it('maskE164 ne révèle jamais le numéro complet', () => {
    expect(maskE164('+22670123456')).toBe('+226•••••456');
    expect(maskE164('+22501234567 89'.replace(' ', ''))).not.toContain('0123456');
  });
});
