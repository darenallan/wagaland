import { describe, expect, it } from 'vitest';
import {
  crashM100FromUniform,
  decideBet,
  effectiveTargetM100,
  m100AtMs,
  maxPayoutM100,
  payoutFor,
  runMsFor,
} from './crash.ts';
import { UNIFORM_RANGE } from './rng.ts';
import { CrashConfig, parseCrashConfig } from './config.ts';

declare const process: { env: Record<string, string | undefined> };

const RTP = 9700;
const CAP = 100_000;
const S = UNIFORM_RANGE;

describe('résultat d’Envol : loi exacte aux bornes (doc 10/envol § 3)', () => {
  it.each([101, 102, 150, 200, 250, 1_000, 10_000, 99_999])(
    'P(M ≥ %i) = rtp / (100·k) : seuil exact de U',
    (k) => {
      const kk = BigInt(k);
      const uMin = S - (BigInt(RTP) * S) / (100n * kk);
      expect(crashM100FromUniform(uMin, RTP, CAP)).toBeGreaterThanOrEqual(k);
      expect(crashM100FromUniform(uMin - 1n, RTP, CAP)).toBeLessThan(k);
      // probabilité = (S − uMin)/S ≈ rtp/(100 k) à 1/S près
      const p = Number(S - uMin) / Number(S);
      expect(Math.abs(p - RTP / (100 * k))).toBeLessThan(1e-12);
    },
  );

  it('bornes : U = 0 → ×1,00 ; U maximal → plafond ; jamais hors [100, plafond]', () => {
    expect(crashM100FromUniform(0n, RTP, CAP)).toBe(100);
    expect(crashM100FromUniform(S - 1n, RTP, CAP)).toBe(CAP);
    expect(() => crashM100FromUniform(S, RTP, CAP)).toThrow(RangeError);
    expect(() => crashM100FromUniform(-1n, RTP, CAP)).toThrow(RangeError);
  });

  it('≈ 3,96 % des manches s’envolent à ×1,00', () => {
    const uMax = S - (BigInt(RTP) * S) / (100n * 101n);
    const p = Number(uMax) / Number(S);
    expect(p).toBeGreaterThan(0.0395);
    expect(p).toBeLessThan(0.0397);
    expect(crashM100FromUniform(uMax - 1n, RTP, CAP)).toBe(100);
  });
});

describe('courbe et paiements', () => {
  it('×2 à ~9,9 s, ×10 à ~32,9 s, plafond ×1 000 à ~98,7 s', () => {
    expect(m100AtMs(0, 70)).toBe(100);
    expect(m100AtMs(9_900, 70)).toBeGreaterThanOrEqual(199);
    expect(m100AtMs(9_900, 70)).toBeLessThanOrEqual(200);
    expect(runMsFor(1_000, 70)).toBeGreaterThan(32_800);
    expect(runMsFor(1_000, 70)).toBeLessThan(33_000);
    expect(runMsFor(100_000, 70)).toBeGreaterThan(98_600);
    expect(runMsFor(100_000, 70)).toBeLessThan(98_800);
    expect(runMsFor(100, 70)).toBe(1_000); // ×1,00 : 1 s à l'écran
  });

  it('le paiement est entier, arrondi vers le bas, plafonné', () => {
    expect(payoutFor(1_000, 250, 5_000_000)).toBe(2_500);
    expect(payoutFor(333, 150, 5_000_000)).toBe(499); // ⌊499,5⌋
    expect(payoutFor(500_000, 100_000, 5_000_000)).toBe(5_000_000);
    expect(maxPayoutM100(500_000, 5_000_000)).toBe(1_000);
    expect(maxPayoutM100(1_000, 5_000_000)).toBe(500_000);
  });
});

describe('sort d’un pari (decideBet)', () => {
  const bet = (stake: number, auto: number | null) => ({
    stake,
    autoCashoutM100: auto,
    maxPayout: 5_000_000,
    capM100: CAP,
  });

  it('encaissement automatique : gagne si cible ≤ résultat (au multiplicateur exact), perd sinon', () => {
    expect(decideBet(bet(1_000, 200), 250, null)).toEqual({
      status: 'WON',
      m100: 200,
      payout: 2_000,
    });
    expect(decideBet(bet(1_000, 250), 250, null)).toEqual({
      status: 'WON',
      m100: 250,
      payout: 2_500,
    });
    expect(decideBet(bet(1_000, 300), 250, null)).toEqual({ status: 'LOST' });
  });

  it('×1,00 : rien n’est encaissable (cible ≥ 101)', () => {
    expect(decideBet(bet(1_000, 101), 100, null)).toEqual({ status: 'LOST' });
    expect(decideBet(bet(1_000, null), 100, null)).toEqual({ status: 'LOST' });
  });

  it('sans automatique ni encaissement : perdu, sauf si la manche atteint le plafond (encaissé au plafond)', () => {
    expect(decideBet(bet(1_000, null), 5_000, null)).toEqual({ status: 'LOST' });
    expect(decideBet(bet(1_000, null), CAP, null)).toEqual({
      status: 'WON',
      m100: CAP,
      payout: 1_000_000,
    });
  });

  it('encaissement manuel : gagne au multiplicateur du serveur, le plus tôt des deux gagne', () => {
    expect(decideBet(bet(1_000, null), 400, 320)).toEqual({
      status: 'WON',
      m100: 320,
      payout: 3_200,
    });
    expect(decideBet(bet(1_000, 250), 400, 320)).toEqual({
      status: 'WON',
      m100: 250,
      payout: 2_500,
    });
    // manuel postérieur au résultat : ignoré
    expect(decideBet(bet(1_000, null), 300, 320)).toEqual({ status: 'LOST' });
  });

  it('plafond de paiement : encaissé automatiquement quand il est atteint, sans changer l’espérance', () => {
    const big = bet(500_000, null);
    expect(effectiveTargetM100(big)).toBe(1_000);
    expect(decideBet(big, 1_500, null)).toEqual({ status: 'WON', m100: 1_000, payout: 5_000_000 });
    expect(decideBet(big, 999, null)).toEqual({ status: 'LOST' });
  });
});

describe('simulation d’un million de manches (doc 09 § 9)', () => {
  // PRNG rapide à graine fixe (rejouable : PROPERTY_SEED). La transformation U → M100 est la VRAIE.
  const seed = Number(process.env.PROPERTY_SEED ?? 20261208) >>> 0;
  function mulberry32(a: number): () => number {
    let s = a >>> 0;
    return () => {
      s = (s + 0x6d2b79f5) >>> 0;
      let t = s;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  it('RTP mesuré à ±4 écarts-types de 97 % pour chaque stratégie', () => {
    const rnd = mulberry32(seed);
    const N = 1_000_000;
    const strategies = [150, 200, 500, 1_000, 10_000];
    const wins = new Map<number, number>(strategies.map((x) => [x, 0]));
    let atOne = 0;
    for (let i = 0; i < N; i += 1) {
      // 53 bits : 32 bits hauts + 21 bits bas
      const hi = Math.floor(rnd() * 2 ** 32);
      const lo = Math.floor(rnd() * 2 ** 21);
      const u = (BigInt(hi) << 21n) | BigInt(lo);
      const m = crashM100FromUniform(u, RTP, CAP);
      if (m === 100) atOne += 1;
      for (const x of strategies) if (m >= x) wins.set(x, (wins.get(x) ?? 0) + 1);
    }
    for (const x of strategies) {
      const multiplier = x / 100;
      const p = 0.97 / multiplier;
      const rtp = ((wins.get(x) ?? 0) * multiplier) / N;
      const sigma = multiplier * Math.sqrt((p * (1 - p)) / N);
      expect(
        Math.abs(rtp - 0.97),
        `×${String(multiplier)} : RTP ${rtp.toFixed(5)} (graine ${String(seed)})`,
      ).toBeLessThan(4 * sigma);
    }
    expect(atOne / N).toBeGreaterThan(0.0385);
    expect(atOne / N).toBeLessThan(0.0405);
  }, 120_000);
});

describe('configuration', () => {
  const good = {
    minBet: 250,
    maxBet: 500_000,
    maxPayout: 5_000_000,
    rtpBp: 9_700,
    capM100: 100_000,
    bettingMs: 10_000,
    endedMs: 5_000,
    rateMicro: 70,
    minAutoCashoutM100: 101,
  };
  it('accepte la configuration d’Envol et refuse toute valeur invalide, inconnue ou incohérente', () => {
    expect(parseCrashConfig(good)).toEqual(good);
    for (const bad of [
      { ...good, rtpBp: 9_999 },
      { ...good, rtpBp: 97.5 },
      { ...good, minBet: 600_000 },
      { ...good, maxPayout: 100 },
      { ...good, rateMicro: 5 },
      { ...good, extra: 1 },
      { ...good, bettingMs: '10000' },
      {},
      null,
    ]) {
      expect(parseCrashConfig(bad)).toBeNull();
    }
    expect(CrashConfig).toBeDefined();
  });
});
