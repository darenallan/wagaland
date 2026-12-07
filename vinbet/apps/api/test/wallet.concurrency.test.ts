import { describe, expect, it } from 'vitest';
import { LedgerError } from '../src/modules/wallet/errors.ts';
import { runInvariantChecks } from '../src/modules/wallet/invariants.ts';
import {
  betStakeEntry,
  betWinEntry,
  depositEntry,
  withdrawalHoldEntry,
} from '../src/modules/wallet/operations.ts';
import { postEntry, type EntryInput } from '../src/modules/wallet/post-entry.ts';
import {
  balanceOf,
  createTestUser,
  post,
  systemAccounts,
  uid,
  withLedgerSql,
} from './ledger-helpers.ts';

/** Concurrence du grand livre (doc 07 § 7) : plusieurs connexions réelles, mêmes lignes verrouillées. */

describe('concurrence', () => {
  it('(a) 20 débits simultanés de 1 000 sur un solde de 5 000 : exactement 5 réussissent, solde final 0', async () => {
    await withLedgerSql(async (sql) => {
      const user = await createTestUser(sql);
      const ctx = { user: user.accounts, system: await systemAccounts(sql) };
      await post(sql, depositEntry(ctx, uid(), 5000));

      const results = await Promise.allSettled(
        Array.from({ length: 20 }, () => post(sql, betStakeEntry(ctx, uid(), 1000))),
      );
      const ok = results.filter((r) => r.status === 'fulfilled');
      const refused = results.filter(
        (r) =>
          r.status === 'rejected' &&
          r.reason instanceof LedgerError &&
          r.reason.code === 'insufficient_funds',
      );
      expect(ok).toHaveLength(5);
      expect(refused).toHaveLength(15); // aucune autre erreur (ni interblocage, ni échec technique)
      expect(await balanceOf(sql, user.accounts.cash)).toBe(0);
      for (const r of await runInvariantChecks(sql)) expect(r.violations, r.id).toEqual([]);
    });
  });

  it('(b) 80 opérations mêlées sur les mêmes comptes, lignes dans un ordre aléatoire : aucun interblocage, invariants intacts', async () => {
    await withLedgerSql(async (sql) => {
      const [a, b] = [await createTestUser(sql), await createTestUser(sql)];
      const system = await systemAccounts(sql);
      const contexts = [
        { user: a.accounts, system },
        { user: b.accounts, system },
      ];
      for (const ctx of contexts) await post(sql, depositEntry(ctx, uid(), 100_000));

      const shuffled = (entry: EntryInput): EntryInput => ({
        ...entry,
        postings: [...entry.postings].sort(() => Math.random() - 0.5),
      });

      const tasks: Promise<unknown>[] = [];
      for (let i = 0; i < 10; i += 1) {
        for (const ctx of contexts) {
          const bet = uid();
          // mise seule, retrait seul, dépôt seul et pari complet (mise puis gain dans UNE transaction)
          tasks.push(
            sql.begin((tx) => postEntry(tx, shuffled(betStakeEntry(ctx, uid(), 500)))),
            sql.begin((tx) => postEntry(tx, shuffled(withdrawalHoldEntry(ctx, uid(), 300)))),
            sql.begin((tx) => postEntry(tx, shuffled(depositEntry(ctx, uid(), 200)))),
            sql.begin(async (tx) => {
              await postEntry(tx, shuffled(betStakeEntry(ctx, bet, 400)));
              await postEntry(tx, shuffled(betWinEntry(ctx, bet, 700)));
            }),
          );
        }
      }
      const settled = await Promise.allSettled(tasks);
      expect(settled).toHaveLength(80);
      // Le solde de départ (100 000) couvre tout : TOUTES les opérations réussissent, aucune ne se bloque.
      for (const r of settled)
        expect(r.status, String((r as PromiseRejectedResult).reason)).toBe('fulfilled');
      for (const r of await runInvariantChecks(sql)) expect(r.violations, r.id).toEqual([]);
    });
  });

  it('(c) la même clé d’idempotence envoyée 10 fois en parallèle : une écriture, solde modifié une fois', async () => {
    await withLedgerSql(async (sql) => {
      const user = await createTestUser(sql);
      const ctx = { user: user.accounts, system: await systemAccounts(sql) };
      const entry = depositEntry(ctx, uid(), 7000);
      const results = await Promise.all(Array.from({ length: 10 }, () => post(sql, entry)));
      expect(results.filter((r) => !r.replayed)).toHaveLength(1);
      expect(results.filter((r) => r.replayed)).toHaveLength(9);
      expect(new Set(results.map((r) => r.entryId)).size).toBe(1);
      expect(await balanceOf(sql, user.accounts.cash)).toBe(7000);
    });
  });
});
