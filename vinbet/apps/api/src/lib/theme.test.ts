import { describe, expect, it } from 'vitest';
import { THEME_COOKIE, readCookie, resolveTheme } from './theme.ts';

describe('readCookie', () => {
  it('lit un cookie parmi plusieurs', () => {
    expect(readCookie('a=1; vb_theme=indigo; b=2', 'vb_theme')).toBe('indigo');
  });
  it('renvoie null si absent ou en-tête vide', () => {
    expect(readCookie(null, 'vb_theme')).toBeNull();
    expect(readCookie('a=1', 'vb_theme')).toBeNull();
  });
  it('ne confond pas deux noms proches', () => {
    expect(readCookie('xvb_theme=indigo', 'vb_theme')).toBeNull();
  });
  it('tolère un encodage invalide', () => {
    expect(readCookie('vb_theme=%E0%A4%A', 'vb_theme')).toBeNull();
  });
});

describe('resolveTheme', () => {
  const base = { cookieHeader: null, abEnabled: true, secure: true } as const;

  it('conserve un cookie valide sans en poser un nouveau', () => {
    expect(resolveTheme({ ...base, cookieHeader: `${THEME_COOKIE}=indigo` })).toEqual({
      theme: 'indigo',
      setCookie: null,
    });
  });

  it('attribue au hasard 50/50 quand il n’y a pas de cookie', () => {
    expect(resolveTheme({ ...base, random: () => 0 }).theme).toBe('encre');
    expect(resolveTheme({ ...base, random: () => 1 }).theme).toBe('indigo');
  });

  it('répartition proche de 50/50 sur 10 000 tirages avec le vrai hasard', () => {
    let indigo = 0;
    for (let i = 0; i < 10_000; i++) if (resolveTheme(base).theme === 'indigo') indigo++;
    expect(indigo).toBeGreaterThan(4700);
    expect(indigo).toBeLessThan(5300);
  });

  it('pose un cookie HttpOnly, SameSite=Lax, 90 jours, Secure en HTTPS', () => {
    const { setCookie } = resolveTheme({ ...base, random: () => 1 });
    expect(setCookie).toContain('vb_theme=indigo');
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('SameSite=Lax');
    expect(setCookie).toContain('Max-Age=7776000');
    expect(setCookie).toContain('Secure');
  });

  it('pas de Secure en HTTP local', () => {
    expect(resolveTheme({ ...base, secure: false, random: () => 0 }).setCookie).not.toContain(
      'Secure',
    );
  });

  it('rejette un cookie invalide et réattribue', () => {
    const d = resolveTheme({ ...base, cookieHeader: 'vb_theme=pirate', random: () => 0 });
    expect(d.theme).toBe('encre');
    expect(d.setCookie).toContain('vb_theme=encre');
  });

  it('interrupteur d’arrêt : thème de contrôle, aucun cookie, même si un cookie indigo existe', () => {
    expect(resolveTheme({ ...base, abEnabled: false, cookieHeader: 'vb_theme=indigo' })).toEqual({
      theme: 'encre',
      setCookie: null,
    });
  });
});
