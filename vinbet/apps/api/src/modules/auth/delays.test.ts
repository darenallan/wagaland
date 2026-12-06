import { describe, expect, it } from 'vitest';
import { ipDelaySeconds, phoneDelaySeconds } from './delays.ts';

describe('délais progressifs par numéro', () => {
  it('60 s, 2 min, 5 min, 15 min, puis 1 h', () => {
    expect([1, 2, 3, 4, 5, 6, 50].map(phoneDelaySeconds)).toEqual([
      60, 120, 300, 900, 3600, 3600, 3600,
    ]);
  });
  it('est monotone croissant', () => {
    for (let n = 1; n < 10; n++)
      expect(phoneDelaySeconds(n + 1)).toBeGreaterThanOrEqual(phoneDelaySeconds(n));
  });
  it('tolère un rang invalide sans lever', () => {
    expect(phoneDelaySeconds(0)).toBe(60);
    expect(phoneDelaySeconds(-3)).toBe(60);
  });
});

describe('délais progressifs par IP', () => {
  it('aucun délai pour les 10 premiers envois de l’heure', () => {
    for (let m = 0; m < 10; m++) expect(ipDelaySeconds(m)).toBe(0);
  });
  it('puis 1 min, 2 min, 5 min, 15 min, 1 h', () => {
    expect([10, 11, 12, 13, 14, 15, 99].map(ipDelaySeconds)).toEqual([
      60, 120, 300, 900, 3600, 3600, 3600,
    ]);
  });
});
