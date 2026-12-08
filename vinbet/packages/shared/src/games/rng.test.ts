import { describe, expect, it } from 'vitest';
import vectors from '../../test-vectors/games.json' with { type: 'json' };
import { crashRound, verifyCrashRound } from './crash.ts';
import {
  UNIFORM_RANGE,
  bytesToHex,
  commitmentOf,
  hexToBytes,
  newServerSeed,
  randomBlock,
  uniform53,
} from './rng.ts';

describe('RNG vérifiable (doc 09 § 2)', () => {
  it("l'engagement de la graine de test est celui du vecteur partagé", async () => {
    expect(await commitmentOf(vectors.serverSeed)).toBe(vectors.commitment);
  });

  it.each(vectors.rounds)(
    'manche $nonce : U et multiplicateur du vecteur partagé',
    async (round) => {
      const { u, m100 } = await crashRound(
        vectors.serverSeed,
        round.nonce,
        vectors.rtpBp,
        vectors.capM100,
      );
      expect(u.toString()).toBe(round.u);
      expect(m100).toBe(round.m100);
    },
  );

  it('une graine fraîche : 64 caractères hexadécimaux, jamais deux fois la même', () => {
    const a = newServerSeed();
    expect(a).toMatch(/^[0-9a-f]{64}$/);
    expect(newServerSeed()).not.toBe(a);
  });

  it("l'uniforme reste dans [0, 2^53) et utilise 53 bits", () => {
    expect(uniform53(new Uint8Array(32))).toBe(0n);
    expect(uniform53(new Uint8Array(32).fill(255))).toBe(UNIFORM_RANGE - 1n);
  });

  it('deux curseurs ou deux nonces donnent deux blocs différents ; entrées invalides refusées', async () => {
    const a = bytesToHex(await randomBlock(vectors.serverSeed, 'crash', 1, 0));
    expect(bytesToHex(await randomBlock(vectors.serverSeed, 'crash', 1, 1))).not.toBe(a);
    expect(bytesToHex(await randomBlock(vectors.serverSeed, 'crash', 2, 0))).not.toBe(a);
    await expect(randomBlock(vectors.serverSeed, 'crash', 0, 0)).rejects.toThrow(RangeError);
    await expect(randomBlock(vectors.serverSeed, 'crash', 1, -1)).rejects.toThrow(RangeError);
    expect(() => hexToBytes('zz')).toThrow(RangeError);
  });

  it('vérification publique : conforme, puis non conforme si un caractère change', async () => {
    const base = {
      serverSeed: vectors.serverSeed,
      nonce: 4,
      commitment: vectors.commitment,
      resultM100: 603,
      rtpBp: vectors.rtpBp,
      capM100: vectors.capM100,
    };
    expect(await verifyCrashRound(base)).toEqual({ commitmentOk: true, resultOk: true });
    const tampered = `${base.serverSeed.slice(0, 63)}0`;
    expect(await verifyCrashRound({ ...base, serverSeed: tampered })).toMatchObject({
      commitmentOk: false,
    });
    expect(await verifyCrashRound({ ...base, resultM100: 604 })).toMatchObject({ resultOk: false });
    expect(await verifyCrashRound({ ...base, serverSeed: 'xyz' })).toEqual({
      commitmentOk: false,
      resultOk: false,
    });
  });
});
