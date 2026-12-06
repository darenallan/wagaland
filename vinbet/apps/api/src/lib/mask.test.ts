import { describe, expect, it } from 'vitest';
import { maskPhone, sanitizeForLog } from './mask.ts';

describe('maskPhone', () => {
  it('garde l’indicatif et les 3 derniers chiffres', () => {
    expect(maskPhone('+22670123456')).toBe('+226•••••456');
    expect(maskPhone('+2250123456789')).toBe('+225•••••••789');
  });
  it('ne révèle jamais le numéro complet', () => {
    const masked = maskPhone('+22670123456');
    expect(masked).not.toContain('70123456');
  });
  it('masque entièrement un numéro trop court', () => {
    expect(maskPhone('1234')).toMatch(/^•+$/);
  });
  it('tolère espaces et tirets', () => {
    expect(maskPhone('+226 70 12 34 56')).toBe('+226•••••456');
  });
});

describe('sanitizeForLog', () => {
  it('remplace les clés sensibles', () => {
    const out = sanitizeForLog({
      otp: '123456',
      token: 'abc',
      Authorization: 'Bearer x',
      cookie: '__Host-vb_sid=1',
      apiKey: 'sk_live_x',
      'x-signature': 'sig',
      OTP_PEPPER: 'p',
      sessionId: 's',
      ok: 'visible',
    }) as Record<string, unknown>;
    for (const key of Object.keys(out)) {
      if (key !== 'ok') expect(out[key]).toBe('[redacted]');
    }
    expect(out.ok).toBe('visible');
  });

  it('masque les numéros de téléphone', () => {
    expect(sanitizeForLog({ phone: '+22670123456' })).toEqual({ phone: '+226•••••456' });
    expect(sanitizeForLog({ msisdn: '22670123456' })).toEqual({ msisdn: '226•••••456' });
  });

  it('traite les objets imbriqués et les tableaux', () => {
    const out = sanitizeForLog({ a: [{ secret: 'x' }], b: { c: { token: 't' } } });
    expect(JSON.stringify(out)).not.toMatch(/"x"|"t"/);
  });

  it('réduit une erreur à son nom et son code (pas de message ni de pile)', () => {
    const err = Object.assign(new Error('connect ECONNREFUSED 10.0.0.5:5432'), {
      code: 'ECONNREFUSED',
    });
    const out = sanitizeForLog({ err }) as { err: Record<string, unknown> };
    expect(out.err).toEqual({ name: 'Error', code: 'ECONNREFUSED' });
    expect(JSON.stringify(out)).not.toContain('10.0.0.5');
  });

  it('tronque les structures trop profondes et sérialise les bigint', () => {
    let deep: Record<string, unknown> = { v: 1 };
    for (let i = 0; i < 20; i++) deep = { n: deep };
    expect(JSON.stringify(sanitizeForLog(deep))).toContain('[truncated]');
    expect(sanitizeForLog({ amount: 5000n })).toEqual({ amount: '5000' });
  });
});
