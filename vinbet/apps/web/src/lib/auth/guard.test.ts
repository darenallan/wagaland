import { describe, expect, it } from 'vitest';
import { redirectTarget, type GuardState } from './guard.ts';

const anon: GuardState = { status: 'anonymous' };
const pending: GuardState = { status: 'authenticated', profile: 'PENDING_PROFILE' };
const active: GuardState = { status: 'authenticated', profile: 'ACTIVE' };

describe('redirectTarget', () => {
  it('ne redirige jamais pendant le chargement', () => {
    expect(redirectTarget({ status: 'loading' }, '/')).toBeNull();
    expect(redirectTarget({ status: 'loading' }, '/connexion')).toBeNull();
  });
  it('sans session : tout renvoie à /connexion', () => {
    expect(redirectTarget(anon, '/')).toBe('/connexion');
    expect(redirectTarget(anon, '/bienvenue')).toBe('/connexion');
    expect(redirectTarget(anon, '/connexion')).toBeNull();
  });
  it('PENDING_PROFILE : tout renvoie à /bienvenue', () => {
    expect(redirectTarget(pending, '/')).toBe('/bienvenue');
    expect(redirectTarget(pending, '/connexion')).toBe('/bienvenue');
    expect(redirectTarget(pending, '/bienvenue')).toBeNull();
  });
  it('ACTIVE : /connexion et /bienvenue renvoient à /', () => {
    expect(redirectTarget(active, '/connexion')).toBe('/');
    expect(redirectTarget(active, '/bienvenue')).toBe('/');
    expect(redirectTarget(active, '/')).toBeNull();
  });
  it('/portefeuille : réservé aux comptes ACTIVE (anonyme → /connexion, PENDING_PROFILE → /bienvenue)', () => {
    expect(redirectTarget(anon, '/portefeuille')).toBe('/connexion');
    expect(redirectTarget(pending, '/portefeuille')).toBe('/bienvenue');
    expect(redirectTarget(active, '/portefeuille')).toBeNull();
  });

  it('/verifier est publique : jamais de redirection, quelle que soit la session', () => {
    expect(redirectTarget({ status: 'anonymous' }, '/verifier')).toBeNull();
    expect(
      redirectTarget({ status: 'authenticated', profile: 'PENDING_PROFILE' }, '/verifier'),
    ).toBeNull();
    expect(redirectTarget({ status: 'authenticated', profile: 'ACTIVE' }, '/verifier/')).toBeNull();
    expect(redirectTarget({ status: 'anonymous' }, '/verifier-pas')).toBe('/connexion');
  });
});
