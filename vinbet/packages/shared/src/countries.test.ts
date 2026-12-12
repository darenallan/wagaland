import { describe, expect, it } from 'vitest';
import {
  COUNTRIES,
  COUNTRY_CODES,
  DEFAULT_COUNTRY,
  defaultCountryFor,
  findNetwork,
  getCountry,
  isSupportedCountry,
} from './countries.ts';

describe('countries — cohérence du référentiel (doc 03)', () => {
  it('contient exactement les 7 pays, dans l’ordre du doc 03', () => {
    expect(COUNTRIES.map((c) => c.iso2)).toEqual(['BF', 'CI', 'BJ', 'TG', 'SN', 'ML', 'NE']);
    expect([...COUNTRY_CODES]).toEqual(COUNTRIES.map((c) => c.iso2));
  });

  it('chaque pays est en XOF', () => {
    for (const c of COUNTRIES) expect(c.currency).toBe('XOF');
  });

  it('indicatifs uniques, sans « + », uniquement des chiffres', () => {
    const codes = COUNTRIES.map((c) => c.callingCode);
    expect(new Set(codes).size).toBe(codes.length);
    for (const code of codes) expect(code).toMatch(/^\d{3}$/);
  });

  it('indicatifs conformes au doc 03', () => {
    const expected = {
      BF: '226',
      CI: '225',
      BJ: '229',
      TG: '228',
      SN: '221',
      ML: '223',
      NE: '227',
    };
    for (const c of COUNTRIES) expect(c.callingCode).toBe(expected[c.iso2]);
  });

  it('l’exemple national a la longueur annoncée et ne contient que des chiffres', () => {
    for (const c of COUNTRIES) {
      expect(c.exampleNational).toMatch(/^\d+$/);
      expect(c.exampleNational).toHaveLength(c.nationalNumberLength);
    }
  });

  it('le placeholder reprend les chiffres de l’exemple', () => {
    for (const c of COUNTRIES) {
      expect(c.examplePlaceholder.replace(/\s/g, '')).toBe(c.exampleNational);
    }
  });

  it('fuseaux IANA valides', () => {
    for (const c of COUNTRIES) {
      expect(() => new Intl.DateTimeFormat('fr-FR', { timeZone: c.timeZone })).not.toThrow();
    }
  });

  it('codes réseau uniques sur tout le référentiel', () => {
    const codes = COUNTRIES.flatMap((c) => c.networks.map((n) => n.code));
    expect(new Set(codes).size).toBe(codes.length);
    expect(codes.length).toBeGreaterThan(0);
  });

  it('chaque pays a au moins un réseau et un mode OTP valide', () => {
    for (const c of COUNTRIES) {
      expect(c.networks.length).toBeGreaterThan(0);
      for (const n of c.networks) {
        expect(['none', 'before_payment', 'after_push']).toContain(n.otpMode);
      }
    }
  });

  it('DF-07 : le Niger n’a qu’Airtel Money', () => {
    expect(getCountry('NE').networks.map((n) => n.code)).toEqual(['airtel_ne']);
  });

  it('le Bénin porte l’aide « 10 chiffres » (doc 03 § 2)', () => {
    const bj = getCountry('BJ');
    expect(bj.nationalNumberLength).toBe(10);
    expect(bj.phoneHint).toContain('01');
  });

  it('isSupportedCountry refuse tout ce qui n’est pas dans la liste', () => {
    for (const ok of COUNTRY_CODES) expect(isSupportedCountry(ok)).toBe(true);
    for (const ko of ['FR', 'NG', 'GH', 'bf', '', 'XX', null, undefined, 226]) {
      expect(isSupportedCountry(ko)).toBe(false);
    }
  });

  it('defaultCountryFor : pays Cloudflare s’il est dans la liste, sinon BF', () => {
    expect(defaultCountryFor('SN')).toBe('SN');
    expect(defaultCountryFor('FR')).toBe(DEFAULT_COUNTRY);
    expect(defaultCountryFor(undefined)).toBe('BF');
    expect(defaultCountryFor(null)).toBe('BF');
  });

  it('findNetwork retrouve un réseau du pays, pas celui d’un autre', () => {
    expect(findNetwork('CI', 'wave_ci')?.name).toBe('Wave');
    expect(findNetwork('BF', 'wave_ci')).toBeUndefined();
  });

  it('réseaux et modes OTP conformes au tableau du doc 03 § 4', () => {
    const expected: Record<string, Record<string, string>> = {
      BF: { orange_bf: 'before_payment', moov_bf: 'none' },
      CI: { orange_ci: 'before_payment', mtn_ci: 'none', moov_ci: 'none', wave_ci: 'none' },
      BJ: { mtn_bj: 'none', moov_bj: 'none', celtiis_bj: 'none' },
      TG: { togocel: 'none', moov_tg: 'none' },
      SN: { orange_sn: 'none', wave_sn: 'none', freemoney_sn: 'none', wizall_sn: 'after_push' },
      ML: { orange_ml: 'none', moov_ml: 'none', mobi_cash_ml: 'none' },
      NE: { airtel_ne: 'none' },
    };
    for (const c of COUNTRIES) {
      const actual = Object.fromEntries(c.networks.map((n) => [n.code, n.otpMode]));
      expect(actual).toEqual(expected[c.iso2]);
    }
  });

  it('getCountry lève sur un pays inconnu', () => {
    expect(() => getCountry('FR' as never)).toThrow();
  });
});
