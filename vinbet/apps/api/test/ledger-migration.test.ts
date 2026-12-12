import { describe, expect, it } from 'vitest';
import type { Queryable } from '../src/lib/db.ts';
import { runInvariantChecks } from '../src/modules/wallet/invariants.ts';
import { post, createTestUser, systemAccounts, uid, withLedgerSql } from './ledger-helpers.ts';
import { depositEntry } from '../src/modules/wallet/operations.ts';

/** Écriture SQL directe (hors postEntry) : sert à vérifier les garanties portées par la base. */
async function rawEntry(
  tx: Queryable,
  key: string,
  lines: readonly { accountId: string; amount: number }[],
  kind = 'deposit',
): Promise<string> {
  const rows = await tx<{ id: string }[]>`
    INSERT INTO ledger_entries (kind, ref_type, ref_id, idempotency_key)
    VALUES (${kind}, 'deposit', ${uid()}, ${key}) RETURNING id`;
  const id = rows[0]?.id ?? '';
  for (const l of lines) {
    await tx`INSERT INTO ledger_postings (entry_id, account_id, amount) VALUES (${id}, ${l.accountId}, ${l.amount})`;
  }
  return id;
}

const key = () => `deposit:${uid()}:credit`;

async function rejects(
  p: Promise<unknown>,
): Promise<{ message: string; code: string | undefined; constraint: string | undefined }> {
  const err = await p.then(
    () => null,
    (e: unknown) => e as { message: string; code?: string; constraint_name?: string },
  );
  expect(err).not.toBeNull();
  const e = err as { message: string; code?: string; constraint_name?: string };
  return { message: e.message, code: e.code, constraint: e.constraint_name };
}

describe('base — comptes (doc 04 critères 12, 13)', () => {
  it('les 4 comptes système existent, un seul de chaque', async () => {
    await withLedgerSql(async (sql) => {
      const rows = await sql<{ kind: string }[]>`
        SELECT kind FROM ledger_accounts WHERE user_id IS NULL ORDER BY kind`;
      expect(rows.map((r) => r.kind)).toEqual(['adjustment', 'house', 'psp_clearing', 'psp_fees']);
    });
  });

  it('un utilisateur naît avec user_cash et user_withdraw_hold à 0 ; aucun doublon possible', async () => {
    await withLedgerSql(async (sql) => {
      const user = await createTestUser(sql);
      const rows = await sql<{ kind: string; balance: number; version: number }[]>`
        SELECT kind, balance, version FROM ledger_accounts WHERE user_id = ${user.id} ORDER BY kind`;
      expect(rows).toEqual([
        { kind: 'user_cash', balance: 0, version: 0 },
        { kind: 'user_withdraw_hold', balance: 0, version: 0 },
      ]);
      expect(
        (
          await rejects(
            sql`INSERT INTO ledger_accounts (user_id, kind) VALUES (${user.id}, 'user_cash')`,
          )
        ).constraint,
      ).toBe('ledger_accounts_user_kind_key');
      expect(
        (await rejects(sql`INSERT INTO ledger_accounts (kind) VALUES ('house')`)).constraint,
      ).toBe('ledger_accounts_system_kind_key');
      expect(
        (await rejects(sql`INSERT INTO ledger_accounts (kind) VALUES ('user_cash')`)).constraint,
      ).toBe('ledger_accounts_owner');
      expect(
        (
          await rejects(
            sql`INSERT INTO ledger_accounts (user_id, kind) VALUES (${user.id}, 'house')`,
          )
        ).constraint,
      ).toBe('ledger_accounts_owner');
    });
  });
});

describe('base — équilibre des écritures (critère 14)', () => {
  it('somme ≠ 0, ligne unique, écriture sans ligne : refusées au COMMIT ; 2 lignes équilibrées : acceptées', async () => {
    await withLedgerSql(async (sql) => {
      const user = await createTestUser(sql);
      const sys = await systemAccounts(sql);
      const cash = user.accounts.cash;

      const unbalanced = await rejects(
        sql.begin((tx) =>
          rawEntry(tx, key(), [
            { accountId: cash, amount: 100 },
            { accountId: sys.psp_clearing, amount: -50 },
          ]),
        ),
      );
      expect(unbalanced.message).toMatch(/déséquilibrée/);

      const single = await rejects(
        sql.begin((tx) => rawEntry(tx, key(), [{ accountId: sys.house, amount: 100 }])),
      );
      expect(single.message).toMatch(/déséquilibrée|moins de 2 lignes/);

      const empty = await rejects(sql.begin((tx) => rawEntry(tx, key(), [])));
      expect(empty.message).toMatch(/moins de 2 lignes/);

      await sql.begin((tx) =>
        rawEntry(tx, key(), [
          { accountId: cash, amount: 100 },
          { accountId: sys.psp_clearing, amount: -100 },
        ]),
      );
      const rows = await sql<
        { balance: number }[]
      >`SELECT balance FROM ledger_accounts WHERE id = ${cash}`;
      expect(rows[0]?.balance).toBe(100); // rien n'a fui des transactions annulées
    });
  });
});

describe('base — ajout seul (critères 15, 16)', () => {
  it('UPDATE, DELETE et TRUNCATE sur écritures et lignes : exception', async () => {
    await withLedgerSql(async (sql) => {
      const user = await createTestUser(sql);
      const sys = await systemAccounts(sql);
      const { entryId } = await post(
        sql,
        depositEntry({ user: user.accounts, system: sys }, uid(), 1000),
      );
      const statements = [
        sql`UPDATE ledger_entries SET note = 'x' WHERE id = ${entryId}`,
        sql`DELETE FROM ledger_entries WHERE id = ${entryId}`,
        sql`TRUNCATE ledger_entries CASCADE`,
        sql`UPDATE ledger_postings SET amount = 1 WHERE entry_id = ${entryId}`,
        sql`DELETE FROM ledger_postings WHERE entry_id = ${entryId}`,
        sql`TRUNCATE ledger_postings`,
      ];
      for (const stmt of statements) {
        expect((await rejects(stmt)).message).toMatch(/ajout seul/);
      }
    });
  });

  it('un compte ne change que par ses lignes : balance, version, identité, DELETE, TRUNCATE refusés', async () => {
    await withLedgerSql(async (sql) => {
      const user = await createTestUser(sql);
      const cash = user.accounts.cash;
      const statements = [
        sql`UPDATE ledger_accounts SET balance = 999 WHERE id = ${cash}`,
        sql`UPDATE ledger_accounts SET version = 5 WHERE id = ${cash}`,
        sql`UPDATE ledger_accounts SET kind = 'house', user_id = NULL WHERE id = ${cash}`,
        sql`DELETE FROM ledger_accounts WHERE id = ${cash}`,
        sql`TRUNCATE ledger_accounts CASCADE`,
      ];
      for (const stmt of statements) {
        expect((await rejects(stmt)).message).toMatch(/ledger_accounts/);
      }
      const rows = await sql<
        { balance: number }[]
      >`SELECT balance FROM ledger_accounts WHERE id = ${cash}`;
      expect(rows[0]?.balance).toBe(0);
    });
  });
});

describe('base — soldes (critères 17, 18)', () => {
  it('une ligne qui rendrait user_cash négatif : 23514 ledger_accounts_nonneg, rien enregistré ; sur un compte système : acceptée', async () => {
    await withLedgerSql(async (sql) => {
      const user = await createTestUser(sql);
      const sys = await systemAccounts(sql);
      const refused = await rejects(
        sql.begin((tx) =>
          rawEntry(tx, key(), [
            { accountId: user.accounts.cash, amount: -1 },
            { accountId: sys.house, amount: 1 },
          ]),
        ),
      );
      expect(refused).toMatchObject({ code: '23514', constraint: 'ledger_accounts_nonneg' });
      // house peut être négative : le débit de la banque passe, la contrepartie joueur reste ≥ 0
      await sql.begin((tx) =>
        rawEntry(tx, key(), [
          { accountId: sys.house, amount: -1_000_000 },
          { accountId: sys.adjustment, amount: 1_000_000 },
        ]),
      );
      await sql.begin((tx) =>
        rawEntry(tx, key(), [
          { accountId: sys.house, amount: 1_000_000 },
          { accountId: sys.adjustment, amount: -1_000_000 },
        ]),
      );
    });
  });

  it('account_seq vaut 1, 2, 3 ; balance_after suit le solde ; version = 3', async () => {
    await withLedgerSql(async (sql) => {
      const user = await createTestUser(sql);
      const ctx = { user: user.accounts, system: await systemAccounts(sql) };
      for (const amount of [1000, 2500, 400]) await post(sql, depositEntry(ctx, uid(), amount));
      const rows = await sql<{ account_seq: number; balance_after: number }[]>`
        SELECT account_seq, balance_after FROM ledger_postings
         WHERE account_id = ${user.accounts.cash} ORDER BY account_seq`;
      expect(rows).toEqual([
        { account_seq: 1, balance_after: 1000 },
        { account_seq: 2, balance_after: 3500 },
        { account_seq: 3, balance_after: 3900 },
      ]);
      const acc = await sql<
        { version: number }[]
      >`SELECT version FROM ledger_accounts WHERE id = ${user.accounts.cash}`;
      expect(acc[0]?.version).toBe(3);
    });
  });
});

describe('base — contraintes de forme (critères 19, 20)', () => {
  it('clé en double ou mal formée, ajustement sans note, kind inconnu, montants hors bornes', async () => {
    await withLedgerSql(async (sql) => {
      const user = await createTestUser(sql);
      const sys = await systemAccounts(sql);
      const k = key();
      await sql.begin((tx) =>
        rawEntry(tx, k, [
          { accountId: user.accounts.cash, amount: 10 },
          { accountId: sys.psp_clearing, amount: -10 },
        ]),
      );
      expect(
        (
          await rejects(
            sql`INSERT INTO ledger_entries (kind, ref_type, ref_id, idempotency_key) VALUES ('deposit','deposit',${uid()},${k})`,
          )
        ).constraint,
      ).toBe('ledger_entries_idempotency_key');
      expect(
        (
          await rejects(
            sql`INSERT INTO ledger_entries (kind, ref_type, ref_id, idempotency_key) VALUES ('deposit','deposit',${uid()},'Mauvaise Clé')`,
          )
        ).constraint,
      ).toBe('ledger_entries_idem_format');
      expect(
        (
          await rejects(
            sql`INSERT INTO ledger_entries (kind, ref_type, ref_id, idempotency_key) VALUES ('adjustment','adjustment',${uid()},${'adjustment:' + uid()})`,
          )
        ).constraint,
      ).toBe('ledger_entries_adjustment_note');
      expect(
        (
          await rejects(
            sql`INSERT INTO ledger_entries (kind, ref_type, ref_id, idempotency_key) VALUES ('bonus','deposit',${uid()},${key()})`,
          )
        ).constraint,
      ).toBe('ledger_entries_kind_valid');

      // Dans une transaction : l'écriture reste sans ligne, mais chaque insertion échoue avant le COMMIT.
      for (const amount of [0, 1_000_000_000_001, -1_000_000_000_001]) {
        const refused = await rejects(
          sql.begin(async (tx) => {
            const entry = await tx<{ id: string }[]>`
              INSERT INTO ledger_entries (kind, ref_type, ref_id, idempotency_key)
              VALUES ('deposit','deposit',${uid()},${key()}) RETURNING id`;
            await tx`INSERT INTO ledger_postings (entry_id, account_id, amount)
                     VALUES (${entry[0]?.id ?? ''}, ${sys.house}, ${amount})`;
          }),
        );
        expect(refused.constraint).toBe('ledger_postings_amount_valid');
      }
    });
  });
});

describe('check:invariants — détection des écarts (critère 12 du doc 07)', () => {
  it('une base saine : aucun écart', async () => {
    await withLedgerSql(async (sql) => {
      const results = await runInvariantChecks(sql);
      expect(results.map((r) => r.id)).toEqual([
        'I1a',
        'I1b',
        'I2a',
        'I2b',
        'I3',
        'I4',
        'I6a',
        'I6b',
        'I6c',
      ]);
      for (const r of results) expect(r.violations, `${r.id} ${r.label}`).toEqual([]);
    });
  });

  it('un compte corrompu (transaction annulée ensuite) est détecté', async () => {
    await withLedgerSql(async (sql) => {
      const user = await createTestUser(sql);
      const ctx = { user: user.accounts, system: await systemAccounts(sql) };
      await post(sql, depositEntry(ctx, uid(), 1000));
      const rollback = new Error('rollback voulu');
      let seen: string[] = [];
      await sql
        .begin(async (tx) => {
          // On désactive le garde-fou le temps de la transaction (DDL transactionnel, annulé) pour fabriquer la corruption.
          await tx`ALTER TABLE ledger_accounts DISABLE TRIGGER ledger_accounts_guard_row`;
          await tx`UPDATE ledger_accounts SET balance = balance + 7 WHERE id = ${user.accounts.cash}`;
          const results = await runInvariantChecks(tx);
          seen = results.filter((r) => r.violations.length > 0).map((r) => r.id);
          throw rollback;
        })
        .catch((e: unknown) => {
          if (e !== rollback) throw e;
        });
      expect(seen).toContain('I2a');
      const after = await runInvariantChecks(sql);
      expect(after.every((r) => r.violations.length === 0)).toBe(true);
    });
  });

  it('un retrait réglé ET libéré, ou un pari gagné ET remboursé, viole I6', async () => {
    await withLedgerSql(async (sql) => {
      const user = await createTestUser(sql);
      const sys = await systemAccounts(sql);
      const ctx = { user: user.accounts, system: sys };
      const {
        withdrawalHoldEntry,
        withdrawalSettleEntry,
        withdrawalReleaseEntry,
        betStakeEntry,
        betWinEntry,
        betRefundEntry,
      } = await import('../src/modules/wallet/operations.ts');
      const rollback = new Error('rollback voulu');
      let seen: string[] = [];
      await sql
        .begin(async (tx) => {
          const { postEntry } = await import('../src/modules/wallet/post-entry.ts');
          await postEntry(tx, depositEntry(ctx, uid(), 10_000));
          const w = uid();
          await postEntry(tx, withdrawalHoldEntry(ctx, w, 1000));
          await postEntry(tx, withdrawalSettleEntry(ctx, w, 1000));
          // Deuxième résolution : le grand livre seul ne l'empêche pas (machine d'état applicative).
          await postEntry(tx, withdrawalHoldEntry(ctx, uid(), 1000)); // autre retrait : solde réservé suffisant
          await postEntry(tx, withdrawalReleaseEntry(ctx, w, 1000)).catch(() => undefined);
          const b = uid();
          await postEntry(tx, betStakeEntry(ctx, b, 500));
          await postEntry(tx, betWinEntry(ctx, b, 900));
          await postEntry(tx, betRefundEntry(ctx, b, 500));
          const results = await runInvariantChecks(tx);
          seen = results.filter((r) => r.violations.length > 0).map((r) => r.id);
          throw rollback;
        })
        .catch((e: unknown) => {
          if (e !== rollback) throw e;
        });
      expect(seen).toContain('I6a');
      expect(seen).toContain('I6b');
    });
  });
});
