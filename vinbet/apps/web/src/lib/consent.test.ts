import { describe, expect, it } from 'vitest';
import { consentCookie, readConsent } from './consent.ts';

describe('consentement', () => {
  it('lit uniquement granted / denied', () => {
    expect(readConsent('a=1; vb_consent=granted')).toBe('granted');
    expect(readConsent('vb_consent=denied')).toBe('denied');
    expect(readConsent('vb_consent=1')).toBeNull();
    expect(readConsent('')).toBeNull();
  });

  it('cookie : 180 jours, SameSite=Lax, Secure en HTTPS', () => {
    const c = consentCookie('granted', true);
    expect(c).toContain('vb_consent=granted');
    expect(c).toContain('Max-Age=15552000');
    expect(c).toContain('SameSite=Lax');
    expect(c).toContain('Secure');
    expect(consentCookie('denied', false)).not.toContain('Secure');
  });
});
