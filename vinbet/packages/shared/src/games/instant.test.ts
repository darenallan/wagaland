import { describe, expect, it } from 'vitest';
import vectors from '../../test-vectors/instant-games.json' with { type: 'json' };
import { resolveCoinflip, type Side } from './coinflip.ts';
import { resolveDice } from './dice.ts';
import {
  DRAW_BLOCKS,
  DrawExhaustedError,
  deriveServerSeed,
  drawerFor,
  drawerFromUniforms,
  instantContext,
  isValidClientSeed,
} from './draw.ts';
import {
  binom,
  effectiveMaxBet,
  instantPayout,
  minesM100,
  parseCoinflipConfig,
  parseDiceConfig,
  parseMinesConfig,
  parseWheelConfig,
} from './instant-config.ts';
import { minesLayout, minesOpenable, minesState, minesTable } from './mines.ts';
import { commitmentOf, randomBlock, uniform53, UNIFORM_RANGE } from './rng.ts';
import { resolveWheel, wheelTable } from './wheel.ts';

declare const process: { env: Record<string, string | undefined> };

const coin = parseCoinflipConfig(vectors.configs.coinflip);
const dice = parseDiceConfig(vectors.configs.dice);
const wheel = parseWheelConfig(vectors.configs.wheel);
const mines = parseMinesConfig(vectors.configs.mines);
if (!coin || !dice || !wheel || !mines) throw new Error('configs de référence invalides');

describe('vecteurs du script de référence Python (doc 09 § 14.2)', () => {
  it("l'engagement de la graine de test est celui du vecteur", async () => {
    expect(await commitmentOf(vectors.serverSeed)).toBe(vectors.commitment);
  });

  it.each(vectors.derivedSeeds)('graine dérivée n° $index', async ({ index, serverSeed }) => {
    expect(await deriveServerSeed(vectors.masterKey, vectors.userId, index)).toBe(serverSeed);
  });

  it.each(vectors.blocks)('bloc $engine nonce $nonce curseur $cursor', async (b) => {
    const block = await randomBlock(
      vectors.serverSeed,
      instantContext(b.engine, vectors.clientSeed),
      b.nonce,
      b.cursor,
    );
    expect(uniform53(block).toString()).toBe(b.u);
  });

  it.each(vectors.coinflip)('Pile ou Face nonce $nonce', async (c) => {
    const draw = await drawerFor(vectors.serverSeed, 'coinflip', vectors.clientSeed, c.nonce);
    const r = resolveCoinflip(coin, { side: c.side as Side }, draw);
    expect(r.result).toEqual(c.result);
    expect(r.m100).toBe(c.m100);
  });

  it.each(vectors.dice)('Dés Duel nonce $nonce', async (c) => {
    const draw = await drawerFor(vectors.serverSeed, 'dice', vectors.clientSeed, c.nonce);
    const r = resolveDice(dice, {}, draw);
    expect(r.result).toEqual(c.result);
    expect(r.m100).toBe(c.m100);
  });

  it.each(vectors.wheel)('La Roue nonce $nonce', async (c) => {
    const draw = await drawerFor(vectors.serverSeed, 'wheel', vectors.clientSeed, c.nonce);
    const r = resolveWheel(wheel, {}, draw);
    expect(r.result).toEqual(c.result);
    expect(r.m100).toBe(c.m100);
  });

  it.each(vectors.mines)('Chasse au trésor nonce $nonce, $mines pièges', async (c) => {
    const draw = await drawerFor(vectors.serverSeed, 'mines', vectors.clientSeed, c.nonce);
    expect(minesLayout(mines.cells, c.mines, draw)).toEqual(c.layout);
  });

  it.each(Object.entries(vectors.minesTable))('table des paliers à %s pièges', (m, table) => {
    expect(minesTable(mines, Number(m))).toEqual(table);
  });
});

describe('drawInt par rejet (doc 09 § 14.2)', () => {
  const limit = (n: bigint): bigint => UNIFORM_RANGE - (UNIFORM_RANGE % n);

  it.each([2, 3, 6, 10, 25, 50, 100])('n = %i : valeurs et rejet aux bornes exacts', (n) => {
    const bn = BigInt(n);
    const lim = limit(bn);
    // dernier U accepté : limit − 1 ; premier rejeté : limit (puis le bloc suivant est lu)
    expect(drawerFromUniforms([lim - 1n])(n)).toBe(Number((lim - 1n) % bn));
    expect(drawerFromUniforms([lim, 7n])(n)).toBe(Number(7n % bn));
    expect(drawerFromUniforms([0n])(n)).toBe(0);
  });

  it('puissance de 2 : jamais de rejet (n = 2 → bit de poids faible)', () => {
    expect(drawerFromUniforms([0n])(2)).toBe(0);
    expect(drawerFromUniforms([UNIFORM_RANGE - 1n])(2)).toBe(1);
  });

  it('consomme les blocs dans l’ordre (un rejet décale les tirages suivants)', () => {
    const lim = limit(6n);
    const d = drawerFromUniforms([lim, 1n, 2n, 3n]);
    expect([d(6), d(6), d(6)]).toEqual([1, 2, 3]);
  });

  it('blocs épuisés → DrawExhaustedError ; n invalide → RangeError', () => {
    expect(() => drawerFromUniforms([])(6)).toThrow(DrawExhaustedError);
    expect(() => drawerFromUniforms([limit(6n)])(6)).toThrow(DrawExhaustedError);
    for (const n of [0, 1, -3, 2.5, Number.NaN, 2 ** 33]) {
      expect(() => drawerFromUniforms([0n])(n)).toThrow(RangeError);
    }
  });

  it('graine client : motif strict', () => {
    for (const ok of ['a', 'Ab_9-z', 'x'.repeat(32)]) expect(isValidClientSeed(ok)).toBe(true);
    for (const bad of ['', 'x'.repeat(33), 'a:b', 'a b', 'é', 12, null]) {
      expect(isValidClientSeed(bad)).toBe(false);
    }
  });

  it('un nonce ou un curseur invalide est refusé', async () => {
    await expect(drawerFor(vectors.serverSeed, 'dice', 'a:b', 1)).rejects.toThrow(RangeError);
    await expect(drawerFor(vectors.serverSeed, 'dice', 'ab', 0)).rejects.toThrow(RangeError);
    expect(DRAW_BLOCKS.mines).toBeGreaterThanOrEqual(40);
  });

  it('la dérivation refuse une clé trop courte et un index invalide', async () => {
    await expect(deriveServerSeed('court', vectors.userId, 1)).rejects.toThrow(RangeError);
    await expect(deriveServerSeed(vectors.masterKey, vectors.userId, 0)).rejects.toThrow(
      RangeError,
    );
  });
});

/** Tirage scripté : rejoue des valeurs données (énumération exhaustive). */
function scripted(values: readonly number[]): (n: number) => number {
  let i = 0;
  return () => values[i++] ?? 0;
}

describe('distributions exactes (énumération)', () => {
  it('Dés Duel : 1 296 tirages → 575 victoires, 146 égalités, 575 défaites ; RTP = 125 575 / 129 600', () => {
    const count = { win: 0, tie: 0, lose: 0 };
    let sum = 0n;
    for (let a = 0; a < 6; a += 1)
      for (let b = 0; b < 6; b += 1)
        for (let c = 0; c < 6; c += 1)
          for (let d = 0; d < 6; d += 1) {
            const r = resolveDice(dice, {}, scripted([a, b, c, d]));
            count[r.result.outcome] += 1;
            sum += BigInt(r.m100);
          }
    expect(count).toEqual({ win: 575, tie: 146, lose: 575 });
    expect(sum).toBe(575n * 193n + 146n * 100n); // 110 975 + 14 600 = 125 575
  });

  it('La Roue : 50 segments, Σ = 4 850 (RTP 97,00 %), aucun voisin identique, table publique', () => {
    expect(wheel.segments).toHaveLength(50);
    expect(wheel.segments.reduce((a, b) => a + b, 0)).toBe(4850);
    for (let i = 0; i < 50; i += 1) {
      expect(wheel.segments[i]).not.toBe(wheel.segments[(i + 1) % 50]);
    }
    expect(wheelTable(wheel.segments)).toEqual([
      { m100: 0, count: 18, probabilityBp: 3600 },
      { m100: 50, count: 11, probabilityBp: 2200 },
      { m100: 100, count: 10, probabilityBp: 2000 },
      { m100: 150, count: 4, probabilityBp: 800 },
      { m100: 200, count: 3, probabilityBp: 600 },
      { m100: 300, count: 2, probabilityBp: 400 },
      { m100: 500, count: 1, probabilityBp: 200 },
      { m100: 1000, count: 1, probabilityBp: 200 },
    ]);
    for (let i = 0; i < 50; i += 1) {
      expect(resolveWheel(wheel, {}, scripted([i])).m100).toBe(wheel.segments[i]);
    }
  });

  it('Pile ou Face : la pièce suit le tirage, ×1,94 si le côté est juste', () => {
    expect(resolveCoinflip(coin, { side: 'pile' }, scripted([0]))).toEqual({
      m100: 194,
      result: { side: 'pile' },
    });
    expect(resolveCoinflip(coin, { side: 'pile' }, scripted([1])).m100).toBe(0);
    expect(resolveCoinflip(coin, { side: 'face' }, scripted([1])).m100).toBe(194);
  });

  it.each([1, 3, 5, 10])(
    'Chasse au trésor, %i pièges : paliers strictement croissants, RTP exact de chaque palier dans [96,0 % ; 97,0 %]',
    (m) => {
      const table = minesTable(mines, m);
      expect(table).toHaveLength(25 - m);
      for (let k = 1; k <= table.length; k += 1) {
        const m100 = table[k - 1] ?? 0;
        if (k > 1) expect(m100).toBeGreaterThan(table[k - 2] ?? 0);
        // RTP du palier = P(survivre k) × m100 / 100, en rationnel : 100·m100·C(N−m,k) / C(N,k) points de base
        const num = 100n * BigInt(m100) * binom(25 - m, k);
        const den = binom(25, k);
        expect(num <= 9700n * den, `palier ${String(k)} > 97 %`).toBe(true);
        expect(num >= 9600n * den, `palier ${String(k)} < 96,0 %`).toBe(true);
      }
    },
  );

  it('Chasse au trésor : valeurs du tableau de la fiche (k = 1 à 5)', () => {
    expect(minesTable(mines, 1).slice(0, 5)).toEqual([101, 105, 110, 115, 121]);
    expect(minesTable(mines, 3).slice(0, 5)).toEqual([110, 125, 144, 167, 195]);
    expect(minesTable(mines, 5).slice(0, 5)).toEqual([121, 153, 195, 253, 332]);
    expect(minesTable(mines, 10).slice(0, 5)).toEqual([161, 277, 490, 898, 1716]);
    expect(minesM100(25, 10, 15, 9700)).toBe(317_069_720);
  });

  it('le pire palier de la config par défaut vaut 96,25 %', () => {
    let worst = 10_000n * 1_000n;
    let worstDen = 1n;
    for (const m of [1, 3, 5, 10]) {
      for (let k = 1; k <= 25 - m; k += 1) {
        const num = 100n * BigInt(minesM100(25, m, k, 9700)) * binom(25 - m, k);
        const den = binom(25, k);
        if (num * worstDen < worst * den) {
          worst = num;
          worstDen = den;
        }
      }
    }
    expect(Number((worst * 10_000n) / worstDen) / 10_000).toBeCloseTo(9625, 0);
  });
});

describe('Chasse au trésor : disposition et état', () => {
  it('pièges distincts, dans la grille, tirés dans l’ordre du Fisher–Yates partiel', () => {
    // tirages scripté : j = i + draw(N − i)
    expect(minesLayout(25, 3, scripted([0, 0, 0]))).toEqual([0, 1, 2]);
    expect(minesLayout(25, 3, scripted([24, 23, 22]))).toEqual([24, 0, 1]);
    expect(() => minesLayout(25, 0, scripted([]))).toThrow(RangeError);
    expect(() => minesLayout(25, 25, scripted([]))).toThrow(RangeError);
  });

  it('état : paliers, encaissement possible dès 1 case, prochain palier', () => {
    const s0 = minesState(mines, 1000, 3, []);
    expect(s0).toMatchObject({
      currentM100: 100,
      currentPayout: 1000,
      nextM100: 110,
      canCashOut: false,
      mustCashOut: false,
    });
    const s2 = minesState(mines, 1000, 3, [4, 12]);
    expect(s2).toMatchObject({
      currentM100: 125,
      currentPayout: 1250,
      nextM100: 144,
      canCashOut: true,
      mustCashOut: false,
    });
  });

  it('plafond : 500 000 et 10 pièges → encaissement automatique à ×8,98 (4 490 000) dès la 4ᵉ case', () => {
    const s3 = minesState(mines, 500_000, 10, [1, 2, 3]);
    expect(s3).toMatchObject({ currentM100: 490, nextM100: 898, mustCashOut: false });
    const s4 = minesState(mines, 500_000, 10, [1, 2, 3, 4]);
    expect(s4).toMatchObject({
      currentM100: 898,
      currentPayout: 4_490_000,
      nextM100: null,
      mustCashOut: true,
    });
  });

  it('grille complète → encaissement automatique ; premier pas payable', () => {
    const all = Array.from({ length: 22 }, (_, i) => i);
    expect(minesState(mines, 250, 3, all).mustCashOut).toBe(true);
    expect(minesOpenable(mines, 500_000, 10)).toBe(true);
    expect(minesOpenable(mines, 500_000, 2)).toBe(false); // 2 ∉ mineChoices
    const tight = parseMinesConfig({
      ...vectors.configs.mines,
      maxPayout: 500_000,
      maxBet: 500_000,
    });
    expect(tight).not.toBeNull();
    if (tight) expect(minesOpenable(tight, 500_000, 10)).toBe(false); // ×1,61 > 500 000
  });
});

describe('configuration : RTP exact et mise maximale effective (doc 09 § 14.4)', () => {
  it('Pile ou Face : 194 accepté ; 196 (98 %) et 160 (80 %) refusés', () => {
    expect(parseCoinflipConfig({ ...vectors.configs.coinflip, winM100: 194 })).not.toBeNull();
    expect(parseCoinflipConfig({ ...vectors.configs.coinflip, winM100: 196 })).toBeNull();
    expect(parseCoinflipConfig({ ...vectors.configs.coinflip, winM100: 160 })).toBeNull();
    expect(parseCoinflipConfig({ ...vectors.configs.coinflip, winM100: 193 })).not.toBeNull(); // 96,5 %
  });

  it('Dés Duel : 193 accepté ; 194 (97,34 %) et 150 (77,8 %) refusés', () => {
    expect(parseDiceConfig({ ...vectors.configs.dice, winM100: 193 })).not.toBeNull();
    expect(parseDiceConfig({ ...vectors.configs.dice, winM100: 194 })).toBeNull();
    expect(parseDiceConfig({ ...vectors.configs.dice, winM100: 150 })).toBeNull();
  });

  it('La Roue : 100 % (Σ 5 000) et 96 % (Σ 4 800) refusés ; 96,5 % (Σ 4 825) accepté', () => {
    const base = vectors.configs.wheel.segments;
    const withSum = (target: number): number[] => {
      const s = [...base];
      s[0] = (s[0] ?? 0) + (target - s.reduce((a, b) => a + b, 0));
      return s;
    };
    expect(parseWheelConfig({ ...vectors.configs.wheel, segments: withSum(5000) })).toBeNull();
    expect(parseWheelConfig({ ...vectors.configs.wheel, segments: withSum(4800) })).toBeNull();
    expect(parseWheelConfig({ ...vectors.configs.wheel, segments: withSum(4825) })).not.toBeNull();
    // sans segment perdant, ou trop court
    expect(
      parseWheelConfig({ ...vectors.configs.wheel, segments: base.map((m) => m || 50) }),
    ).toBeNull();
    expect(
      parseWheelConfig({
        ...vectors.configs.wheel,
        segments: [0, 0, 100, 200, 300, 400, 500, 1000],
      }),
    ).toBeNull();
  });

  it('mise maximale effective : ×10 → 500 000 ; ×20 → 250 000 (la mise est refusée, jamais le paiement tronqué)', () => {
    expect(effectiveMaxBet(wheel, 1000)).toBe(500_000);
    expect(effectiveMaxBet(wheel, 2000)).toBe(250_000);
    expect(effectiveMaxBet({ ...wheel, maxPayout: 100_000 }, 194)).toBe(51_546);
    expect(instantPayout(251, 193)).toBe(484);
    expect(instantPayout(500_000, 1000)).toBe(5_000_000);
  });

  it('refus : champ inconnu, valeur non entière, minBet > maxBet, maxPayout < maxBet', () => {
    expect(parseCoinflipConfig({ ...vectors.configs.coinflip, extra: 1 })).toBeNull();
    expect(parseCoinflipConfig({ ...vectors.configs.coinflip, minBet: 250.5 })).toBeNull();
    expect(parseCoinflipConfig({ ...vectors.configs.coinflip, minBet: 600_000 })).toBeNull();
    expect(parseCoinflipConfig({ ...vectors.configs.coinflip, maxPayout: 100_000 })).toBeNull();
    expect(parseCoinflipConfig({})).toBeNull();
    expect(parseDiceConfig(null)).toBeNull();
  });

  it('Chasse au trésor : choix invalides, grille incohérente et paliers hors tolérance refusés', () => {
    const c = vectors.configs.mines;
    expect(parseMinesConfig({ ...c, mineChoices: [1, 3, 3] })).toBeNull();
    expect(parseMinesConfig({ ...c, defaultMines: 4 })).toBeNull();
    expect(parseMinesConfig({ ...c, cells: 24, columns: 5 })).toBeNull();
    expect(parseMinesConfig({ ...c, mineChoices: [1, 25] })).toBeNull();
    expect(parseMinesConfig({ ...c, rtpBp: 9990 })).not.toBeNull();
    expect(parseMinesConfig({ ...c, rtpBp: 9500 })).toBeNull(); // 1 pièges, 1 case : ×0,98 (< ×1,01)
    expect(parseMinesConfig({ ...c, openTtlMs: 10 })).toBeNull();
    // un palier qui dépasse le plafond d'entier de la colonne → refusé
    expect(
      parseMinesConfig({ ...c, cells: 49, columns: 7, mineChoices: [10], defaultMines: 10 }),
    ).toBeNull();
  });
});

describe('simulation d’un million de paris par jeu (doc 09 § 14.8-8)', () => {
  const seed = Number(process.env.PROPERTY_SEED ?? 20261211) >>> 0;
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
  /** Tirage rapide injecté à la place du HMAC : la transformation `resolve` est la VRAIE. */
  const fastDraw = (rnd: () => number) => (n: number) => Math.floor(rnd() * n);
  const N = 1_000_000;

  it('Pile ou Face : RTP à ±4 σ de 97,00 % et pile à ±4 σ de 50 %', () => {
    const draw = fastDraw(mulberry32(seed));
    let total = 0;
    let piles = 0;
    for (let i = 0; i < N; i += 1) {
      const r = resolveCoinflip(coin, { side: 'pile' }, draw);
      total += r.m100;
      if (r.result.side === 'pile') piles += 1;
    }
    const rtp = total / 100 / N;
    expect(Math.abs(rtp - 0.97), `RTP ${rtp.toFixed(5)} (graine ${String(seed)})`).toBeLessThan(
      4 * (0.97 / Math.sqrt(N)),
    );
    expect(Math.abs(piles / N - 0.5)).toBeLessThan(4 * (0.5 / Math.sqrt(N)));
  }, 120_000);

  it('Dés Duel : RTP à ±4 σ de 96,894 % et fréquences gagné / égalité / perdu', () => {
    const draw = fastDraw(mulberry32(seed + 1));
    const exact = 125_575 / 129_600;
    const sigma =
      Math.sqrt((575 / 1296) * 1.93 ** 2 + (146 / 1296) * 1 - exact ** 2) / Math.sqrt(N);
    let total = 0;
    const c = { win: 0, tie: 0, lose: 0 };
    for (let i = 0; i < N; i += 1) {
      const r = resolveDice(dice, {}, draw);
      total += r.m100;
      c[r.result.outcome] += 1;
    }
    const rtp = total / 100 / N;
    expect(Math.abs(rtp - exact), `RTP ${rtp.toFixed(5)} (graine ${String(seed)})`).toBeLessThan(
      4 * sigma,
    );
    for (const [k, p] of [
      ['win', 575 / 1296],
      ['tie', 146 / 1296],
      ['lose', 575 / 1296],
    ] as const) {
      expect(Math.abs(c[k] / N - p)).toBeLessThan(4 * Math.sqrt((p * (1 - p)) / N));
    }
  }, 120_000);

  it('La Roue : RTP à ±4 σ de 97,00 % et fréquence de chaque segment à ±4 σ de 1/50', () => {
    const draw = fastDraw(mulberry32(seed + 2));
    const hits = new Array<number>(50).fill(0);
    let total = 0;
    for (let i = 0; i < N; i += 1) {
      const r = resolveWheel(wheel, {}, draw);
      total += r.m100;
      hits[r.result.index] = (hits[r.result.index] ?? 0) + 1;
    }
    const mean = 0.97;
    const var2 = wheel.segments.reduce((a, m) => a + (m / 100) ** 2, 0) / 50 - mean ** 2;
    const rtp = total / 100 / N;
    expect(Math.abs(rtp - mean), `RTP ${rtp.toFixed(5)} (graine ${String(seed)})`).toBeLessThan(
      4 * Math.sqrt(var2 / N),
    );
    for (const h of hits)
      expect(Math.abs(h / N - 0.02)).toBeLessThan(4 * Math.sqrt((0.02 * 0.98) / N));
  }, 120_000);

  it.each([1, 3, 5, 10])(
    'Chasse au trésor, %i pièges : RTP de chaque stratégie à ±4 σ du palier exact ; chaque case est un piège avec la fréquence m/25',
    (m) => {
      const draw = fastDraw(mulberry32(seed + 3 + m));
      const table = minesTable(mines, m);
      const strategies = [1, 2, 3, 5, table.length];
      // Ordre de révélation fixe 0, 1, 2… (la disposition est uniforme : même loi que n'importe quel ordre).
      const survived = new Map<number, number>(strategies.map((k) => [k, 0]));
      const cellHits = new Array<number>(25).fill(0);
      for (let i = 0; i < N; i += 1) {
        const layout = minesLayout(25, m, draw);
        let first = 25;
        for (const cell of layout) {
          cellHits[cell] = (cellHits[cell] ?? 0) + 1;
          if (cell < first) first = cell;
        }
        for (const k of strategies) if (first >= k) survived.set(k, (survived.get(k) ?? 0) + 1);
      }
      for (const k of strategies) {
        const m100 = table[k - 1] ?? 0;
        const p = Number(binom(25 - m, k)) / Number(binom(25, k));
        const exact = (p * m100) / 100;
        const rtp = ((survived.get(k) ?? 0) * m100) / 100 / N;
        const sigma = (m100 / 100) * Math.sqrt((p * (1 - p)) / N);
        expect(
          Math.abs(rtp - exact),
          `k=${String(k)} RTP ${rtp.toFixed(5)} (graine ${String(seed)})`,
        ).toBeLessThan(4 * sigma);
        expect(exact).toBeLessThanOrEqual(0.97 + 1e-12);
        expect(exact).toBeGreaterThanOrEqual(0.96);
      }
      const q = m / 25;
      for (const h of cellHits)
        expect(Math.abs(h / N - q)).toBeLessThan(4 * Math.sqrt((q * (1 - q)) / N));
    },
    180_000,
  );
});
