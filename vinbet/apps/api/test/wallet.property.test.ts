import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import type { Sql } from '../src/lib/db.ts';
import { runInvariantChecks } from '../src/modules/wallet/invariants.ts';
import { LedgerError } from '../src/modules/wallet/errors.ts';
import {
  adjustmentEntry,
  betRefundEntry,
  betStakeEntry,
  betWinEntry,
  depositEntry,
  withdrawalHoldEntry,
  withdrawalReleaseEntry,
  withdrawalSettleEntry,
} from '../src/modules/wallet/operations.ts';
import type { EntryInput } from '../src/modules/wallet/post-entry.ts';
import {
  balances,
  createTestUser,
  post,
  systemAccounts,
  uid,
  withLedgerSql,
} from './ledger-helpers.ts';

/**
 * Tests de propriétés du grand livre (doc 07 § 7) : séquences aléatoires d'opérations ; après chacune,
 * les soldes en base égalent un MODÈLE en mémoire et les invariants sont intacts.
 * Générateur à graine (aucune bibliothèque) : en cas d'échec, la graine est dans le message.
 * Rejouer : `PROPERTY_SEED=<graine> PROPERTY_RUNS=1 npm test -w @vinbet/api`.
 */

const config = env as unknown as { PROPERTY_SEED?: string; PROPERTY_RUNS?: string };
const BASE_SEED = Number(config.PROPERTY_SEED ?? '20261206');
const RUNS = Number(config.PROPERTY_RUNS ?? '50');
const OPS_PER_RUN = 40;
const USERS = 3;

/** mulberry32 : petit PRNG déterministe. */
function prng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface UserModel {
  cash: number;
  hold: number;
  /** retraits bloqués non résolus */
  held: { id: string; amount: number }[];
  /** paris misés non résolus */
  staked: { id: string; stake: number }[];
}

const stats = { posted: 0, refused: 0, replayed: 0 };

type Outcome = { kind: 'ok' } | { kind: 'insufficient' };

async function runSequence(sql: Sql, seed: number): Promise<void> {
  const rand = prng(seed);
  const int = (min: number, max: number) => min + Math.floor(rand() * (max - min + 1));
  const pick = <T>(items: readonly T[]): T => items[int(0, items.length - 1)] as T;

  const system = await systemAccounts(sql);
  const users = [];
  for (let i = 0; i < USERS; i += 1) users.push(await createTestUser(sql));
  const models: UserModel[] = users.map(() => ({ cash: 0, hold: 0, held: [], staked: [] }));
  const sysIds = [system.house, system.psp_clearing, system.adjustment];
  const sysStart = await balances(sql, sysIds);
  const sysDelta = { house: 0, psp_clearing: 0, adjustment: 0 };
  const posted: EntryInput[] = [];

  const apply = async (entry: EntryInput): Promise<Outcome> => {
    try {
      const res = await post(sql, entry);
      expect(res.replayed).toBe(false);
      posted.push(entry);
      stats.posted += 1;
      return { kind: 'ok' };
    } catch (err) {
      if (err instanceof LedgerError && err.code === 'insufficient_funds') {
        stats.refused += 1;
        return { kind: 'insufficient' };
      }
      throw err;
    }
  };

  for (let step = 0; step < OPS_PER_RUN; step += 1) {
    const ui = int(0, USERS - 1);
    const user = users[ui]!;
    const m = models[ui]!;
    const ctx = { user: user.accounts, system };
    const op = pick([
      'deposit',
      'deposit',
      'hold',
      'settle',
      'release',
      'stake',
      'stake',
      'win',
      'refund',
      'adj_credit',
      'adj_debit',
      'replay',
    ] as const);
    const amount = int(1, 5000);

    switch (op) {
      case 'deposit': {
        const out = await apply(depositEntry(ctx, uid(), amount));
        expect(out.kind).toBe('ok');
        m.cash += amount;
        sysDelta.psp_clearing -= amount;
        break;
      }
      case 'hold': {
        const id = uid();
        const out = await apply(withdrawalHoldEntry(ctx, id, amount));
        if (amount <= m.cash) {
          expect(out.kind).toBe('ok');
          m.cash -= amount;
          m.hold += amount;
          m.held.push({ id, amount });
        } else expect(out.kind).toBe('insufficient');
        break;
      }
      case 'settle':
      case 'release': {
        const w = m.held.shift();
        if (!w) break;
        const entry =
          op === 'settle'
            ? withdrawalSettleEntry(ctx, w.id, w.amount)
            : withdrawalReleaseEntry(ctx, w.id, w.amount);
        expect((await apply(entry)).kind).toBe('ok');
        m.hold -= w.amount;
        if (op === 'settle') sysDelta.psp_clearing += w.amount;
        else m.cash += w.amount;
        break;
      }
      case 'stake': {
        const id = uid();
        const out = await apply(betStakeEntry(ctx, id, amount));
        if (amount <= m.cash) {
          expect(out.kind).toBe('ok');
          m.cash -= amount;
          sysDelta.house += amount;
          m.staked.push({ id, stake: amount });
        } else expect(out.kind).toBe('insufficient');
        break;
      }
      case 'win': {
        const bet = m.staked.shift();
        if (!bet) break;
        const payout = int(1, bet.stake * 3);
        expect((await apply(betWinEntry(ctx, bet.id, payout))).kind).toBe('ok');
        m.cash += payout;
        sysDelta.house -= payout;
        break;
      }
      case 'refund': {
        const bet = m.staked.shift();
        if (!bet) break;
        expect((await apply(betRefundEntry(ctx, bet.id, bet.stake))).kind).toBe('ok');
        m.cash += bet.stake;
        sysDelta.house -= bet.stake;
        break;
      }
      case 'adj_credit':
      case 'adj_debit': {
        const credit = op === 'adj_credit';
        const out = await apply(
          adjustmentEntry(ctx, uid(), credit ? 'credit' : 'debit', amount, 'Ajustement de test'),
        );
        if (credit) {
          expect(out.kind).toBe('ok');
          m.cash += amount;
          sysDelta.adjustment -= amount;
        } else if (amount <= m.cash) {
          expect(out.kind).toBe('ok');
          m.cash -= amount;
          sysDelta.adjustment += amount;
        } else expect(out.kind).toBe('insufficient');
        break;
      }
      case 'replay': {
        // Rejouer une écriture déjà postée : aucun effet, `replayed: true`.
        const entry = posted.length > 0 ? pick(posted) : null;
        if (!entry) break;
        const res = await post(sql, entry);
        expect(res.replayed).toBe(true);
        stats.replayed += 1;
        break;
      }
    }

    // Après CHAQUE opération (réussie, refusée ou rejouée) : la base égale le modèle.
    const real = await balances(sql, [user.accounts.cash, user.accounts.hold]);
    expect(real[user.accounts.cash], `cash user ${ui}, étape ${step}, op ${op}`).toBe(m.cash);
    expect(real[user.accounts.hold], `hold user ${ui}, étape ${step}, op ${op}`).toBe(m.hold);
    expect(m.cash).toBeGreaterThanOrEqual(0);
    expect(m.hold).toBeGreaterThanOrEqual(0);
  }

  const sysEnd = await balances(sql, sysIds);
  expect(sysEnd[system.house]).toBe((sysStart[system.house] ?? 0) + sysDelta.house);
  expect(sysEnd[system.psp_clearing]).toBe(
    (sysStart[system.psp_clearing] ?? 0) + sysDelta.psp_clearing,
  );
  expect(sysEnd[system.adjustment]).toBe((sysStart[system.adjustment] ?? 0) + sysDelta.adjustment);

  // Conservation : tout ce que les joueurs détiennent vient de la banque, de SasPay ou d'ajustements.
  const players = models.reduce((sum, m) => sum + m.cash + m.hold, 0);
  expect(players).toBe(-sysDelta.house - sysDelta.psp_clearing - sysDelta.adjustment);

  for (const r of await runInvariantChecks(sql)) {
    expect(r.violations, `${r.id} ${r.label}`).toEqual([]);
  }
}

describe(`propriétés du grand livre (${RUNS} séquences × ${OPS_PER_RUN} opérations, graine de base ${BASE_SEED})`, () => {
  it('toute séquence aléatoire respecte le modèle et les invariants', async () => {
    await withLedgerSql(async (sql) => {
      for (let run = 0; run < RUNS; run += 1) {
        const seed = BASE_SEED + run;
        try {
          await runSequence(sql, seed);
        } catch (err) {
          throw new Error(
            `Échec de la séquence ${run} — rejouer avec PROPERTY_SEED=${seed} PROPERTY_RUNS=1 : ${String(err)}`,
            { cause: err },
          );
        }
      }
      // Le test n'est pas vide : des écritures, des refus et des rejeux ont bien eu lieu.
      expect(stats.posted).toBeGreaterThanOrEqual(RUNS * 5);
      expect(stats.refused).toBeGreaterThan(0);
      expect(stats.replayed).toBeGreaterThan(0);
    });
  }, 300_000);
});
