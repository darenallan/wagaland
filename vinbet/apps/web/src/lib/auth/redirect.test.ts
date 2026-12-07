import { describe, expect, it } from 'vitest';
import { depositIdOf, safeRedirectPath } from './redirect.ts';

const ID = '0b1d6c1e-5f6a-4a4b-9c55-1f2a3b4c5d6e';

describe('safeRedirectPath : jamais de redirection ouverte', () => {
  it('accepte le suivi d’un dépôt', () => {
    expect(safeRedirectPath(`/caisse/depot/${ID}`)).toBe(`/caisse/depot/${ID}`);
    expect(depositIdOf(`/caisse/depot/${ID}`)).toBe(ID);
  });
  it.each([
    null,
    undefined,
    '',
    '/',
    '/portefeuille',
    '/caisse/depot',
    '/caisse/depot/',
    `/caisse/depot/${ID}/`,
    `/caisse/depot/${ID}?x=1`,
    `/caisse/depot/${ID}#x`,
    `//evil.example/caisse/depot/${ID}`,
    `https://evil.example/caisse/depot/${ID}`,
    `/\\evil.example`,
    `/caisse/depot/../../${ID}`,
    '/caisse/depot/pas-un-uuid',
    `javascript:alert(1)`,
  ])('refuse %s', (raw) => {
    expect(safeRedirectPath(raw)).toBeNull();
    expect(depositIdOf(String(raw))).toBeNull();
  });
});
