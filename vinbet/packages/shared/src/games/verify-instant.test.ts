import { describe, expect, it } from 'vitest';
import { drawerFor } from './draw.ts';
import { resolveCoinflip } from './coinflip.ts';
import { resolveDice } from './dice.ts';
import {
  instantPayout,
  minesM100,
  parseCoinflipConfig,
  parseDiceConfig,
  parseMinesConfig,
  parseWheelConfig,
} from './instant-config.ts';
import { minesLayout } from './mines.ts';
import { commitmentOf } from './rng.ts';
import { verifyInstantBet, type VerifiableBet } from './verify-instant.ts';
import { resolveWheel } from './wheel.ts';

const SEED = 'ab'.repeat(32);
const BASE = { minBet: 250, maxBet: 500000, maxPayout: 5000000, rtpBp: 9700 };
const WHEEL = [
  1000, 50, 0, 150, 0, 100, 200, 0, 50, 100, 0, 50, 300, 0, 100, 150, 100, 50, 0, 200, 0, 50, 0, 50,
  0, 500, 50, 0, 150, 50, 0, 200, 50, 100, 0, 100, 0, 300, 100, 0, 100, 0, 150, 0, 50, 0, 50, 100,
  0, 100,
];
const CONFIGS = {
  coinflip: { ...BASE, winM100: 194 },
  dice: { ...BASE, winM100: 193, tieM100: 100 },
  wheel: { ...BASE, segments: WHEEL },
  mines: {
    ...BASE,
    cells: 25,
    columns: 5,
    mineChoices: [1, 3, 5, 10],
    defaultMines: 3,
    openTtlMs: 3_600_000,
  },
};

async function seedFields(nonce: number) {
  return {
    commitment: await commitmentOf(SEED),
    clientSeed: 'client_1',
    nonce,
    revealedSeed: SEED as string | null,
  };
}

describe('verifyInstantBet', () => {
  it('Pile ou Face, Dés, Roue : un pari honnête est conforme, une falsification est détectée', async () => {
    for (let nonce = 1; nonce <= 40; nonce += 1) {
      const seed = await seedFields(nonce);
      const flip = resolveCoinflip(
        parseCoinflipConfig(CONFIGS.coinflip)!,
        { side: 'pile' },
        await drawerFor(SEED, 'coinflip', 'client_1', nonce),
      );
      const bet: VerifiableBet = {
        status: flip.m100 > 0 ? 'WON' : 'LOST',
        stake: 1000,
        payout: flip.m100 > 0 ? instantPayout(1000, flip.m100) : null,
        m100: flip.m100,
        params: { side: 'pile' },
        result: { ...flip.result },
        seed,
        config: CONFIGS.coinflip,
      };
      expect(await verifyInstantBet('coinflip', bet)).toEqual({
        state: 'checked',
        commitmentOk: true,
        resultOk: true,
        paymentOk: true,
      });
      const other = flip.result.side === 'pile' ? 'face' : 'pile';
      const forged = await verifyInstantBet('coinflip', { ...bet, result: { side: other } });
      expect(forged).toMatchObject({ resultOk: false });
    }

    const dice = resolveDice(
      parseDiceConfig(CONFIGS.dice)!,
      {},
      await drawerFor(SEED, 'dice', 'client_1', 7),
    );
    const diceBet: VerifiableBet = {
      status: dice.m100 > 0 ? 'WON' : 'LOST',
      stake: 777,
      payout: dice.m100 > 0 ? instantPayout(777, dice.m100) : null,
      m100: dice.m100,
      params: {},
      result: JSON.parse(JSON.stringify(dice.result)) as Record<string, unknown>,
      seed: await seedFields(7),
      config: CONFIGS.dice,
    };
    expect(await verifyInstantBet('dice', diceBet)).toMatchObject({
      resultOk: true,
      paymentOk: true,
    });

    const wheel = resolveWheel(
      parseWheelConfig(CONFIGS.wheel)!,
      {},
      await drawerFor(SEED, 'wheel', 'client_1', 9),
    );
    const wheelBet: VerifiableBet = {
      status: wheel.m100 > 0 ? 'WON' : 'LOST',
      stake: 500,
      payout: wheel.m100 > 0 ? instantPayout(500, wheel.m100) : null,
      m100: wheel.m100,
      params: {},
      result: { ...wheel.result },
      seed: await seedFields(9),
      config: CONFIGS.wheel,
    };
    expect(await verifyInstantBet('wheel', wheelBet)).toMatchObject({
      resultOk: true,
      paymentOk: true,
    });
    // Un paiement qui ne correspond pas au multiplicateur est détecté.
    const cheat = await verifyInstantBet('wheel', {
      ...wheelBet,
      status: 'WON',
      payout: 1,
      m100: 100,
    });
    expect(cheat).toMatchObject({ paymentOk: false });
  });

  it('graine non révélée : rien à vérifier ; engagement falsifié : détecté', async () => {
    const seed = await seedFields(1);
    const base: VerifiableBet = {
      status: 'LOST',
      stake: 500,
      payout: null,
      m100: 0,
      params: { side: 'pile' },
      result: { side: 'face' },
      seed: { ...seed, revealedSeed: null },
      config: CONFIGS.coinflip,
    };
    expect(await verifyInstantBet('coinflip', base)).toEqual({ state: 'unrevealed' });
    const bad = await verifyInstantBet('coinflip', {
      ...base,
      seed: { ...seed, commitment: '0'.repeat(64) },
    });
    expect(bad).toMatchObject({ state: 'checked', commitmentOk: false });
  });

  it('Chasse au trésor : partie encaissée, perdue et remboursée', async () => {
    const config = parseMinesConfig(CONFIGS.mines)!;
    const nonce = 3;
    const layout = minesLayout(25, 3, await drawerFor(SEED, 'mines', 'client_1', nonce));
    const safe = Array.from({ length: 25 }, (_, i) => i).filter((i) => !layout.includes(i));
    const common = {
      stake: 2000,
      params: { mines: 3 },
      seed: await seedFields(nonce),
      config: CONFIGS.mines,
    };

    const picks = safe.slice(0, 4);
    const m100 = minesM100(25, 3, 4, config.rtpBp);
    const won: VerifiableBet = {
      ...common,
      status: 'WON',
      payout: instantPayout(2000, m100),
      m100,
      result: { picks, hit: null, mines: layout },
    };
    expect(await verifyInstantBet('mines', won)).toMatchObject({ resultOk: true, paymentOk: true });
    expect(
      await verifyInstantBet('mines', {
        ...won,
        result: { picks: [...picks.slice(0, 3), layout[0]], hit: null, mines: layout },
      }),
    ).toMatchObject({ resultOk: false });
    expect(
      await verifyInstantBet('mines', {
        ...won,
        result: { picks, hit: null, mines: [...layout].reverse() },
      }),
    ).toMatchObject({ resultOk: false });

    const lost: VerifiableBet = {
      ...common,
      status: 'LOST',
      payout: null,
      m100: 0,
      result: { picks: safe.slice(0, 2), hit: layout[1], mines: layout },
    };
    expect(await verifyInstantBet('mines', lost)).toMatchObject({
      resultOk: true,
      paymentOk: true,
    });

    const refunded: VerifiableBet = {
      ...common,
      status: 'REFUNDED',
      payout: null,
      m100: 100,
      result: { picks: [], hit: null, mines: layout },
    };
    expect(await verifyInstantBet('mines', refunded)).toMatchObject({
      resultOk: true,
      paymentOk: true,
    });
  });

  it('moteur inconnu ou configuration invalide : non conforme', async () => {
    const seed = await seedFields(1);
    const bet: VerifiableBet = {
      status: 'LOST',
      stake: 500,
      payout: null,
      m100: 0,
      params: {},
      result: {},
      seed,
      config: { rien: 1 },
    };
    expect(await verifyInstantBet('crash', bet)).toMatchObject({ resultOk: false });
    expect(await verifyInstantBet('wheel', bet)).toMatchObject({ resultOk: false });
  });
});
