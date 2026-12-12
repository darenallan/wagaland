import { describe, expect, it } from 'vitest';
import { isRoundId, parseManual, type ManualFields } from './input.ts';

const ok: ManualFields = {
  nonce: '42',
  commitment: 'a'.repeat(64),
  serverSeed: 'B'.repeat(64),
  result: '1,33',
  rtp: '97',
  cap: '1000',
};

describe('isRoundId', () => {
  it('accepte un UUID (espaces tolérés), refuse le reste', () => {
    expect(isRoundId(' 3f2b8c1e-5a47-4d0e-9b1c-6e7f8a9b0c1d ')).toBe(true);
    expect(isRoundId('3f2b8c1e')).toBe(false);
    expect(isRoundId('')).toBe(false);
  });
});

describe('parseManual', () => {
  it('convertit la saisie en valeurs du moteur (centièmes, points de base)', () => {
    expect(parseManual(ok)).toEqual({
      nonce: 42,
      commitment: 'a'.repeat(64),
      serverSeed: 'b'.repeat(64),
      resultM100: 133,
      rtpBp: 9700,
      capM100: 100_000,
    });
    expect(parseManual({ ...ok, rtp: '97,5' })?.rtpBp).toBe(9750);
  });
  it.each([
    ['nonce', '0'],
    ['nonce', 'abc'],
    ['commitment', 'xyz'],
    ['serverSeed', 'a'.repeat(63)],
    ['result', '0,5'],
    ['result', ''],
    ['rtp', 'beaucoup'],
    ['cap', ''],
  ] as const)('refuse %s = %j', (field, value) => {
    expect(parseManual({ ...ok, [field]: value })).toBeNull();
  });
});
