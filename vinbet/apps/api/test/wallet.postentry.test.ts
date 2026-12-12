import { describe, expect, it } from 'vitest';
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
import { LedgerError } from '../src/modules/wallet/errors.ts';
import { postEntry, type EntryInput } from '../src/modules/wallet/post-entry.ts';
import {
  balanceOf,
  createTestUser,
  post,
  systemAccounts,
  uid,
  withLedgerSql,
} from './ledger-helpers.ts';

async function setup(sql: Parameters<Parameters<typeof withLedgerSql>[0]>[0]) {
  const user = await createTestUser(sql);
  const system = await systemAccounts(sql);
  return { user, system, ctx: { user: user.accounts, system } };
}

async function expectLedgerError(promise: Promise<unknown>, code: string) {
  const err = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(LedgerError);
  expect((err as LedgerError).code).toBe(code);
}

describe('postEntry — opérations du doc 07 § 3 (critères 1 à 3)', () => {
  it('dépôt : user_cash +A, psp_clearing −A, écriture à 2 lignes', async () => {
    await withLedgerSql(async (sql) => {
      const { user, system, ctx } = await setup(sql);
      const before = await balanceOf(sql, system.psp_clearing);
      const res = await post(sql, depositEntry(ctx, uid(), 5000));
      expect(res.replayed).toBe(false);
      expect(await balanceOf(sql, user.accounts.cash)).toBe(5000);
      expect(await balanceOf(sql, system.psp_clearing)).toBe(before - 5000);
      const lines = await sql`SELECT 1 FROM ledger_postings WHERE entry_id = ${res.entryId}`;
      expect(lines).toHaveLength(2);
    });
  });

  it('retrait : blocage, puis règlement OU libération', async () => {
    await withLedgerSql(async (sql) => {
      const { user, system, ctx } = await setup(sql);
      await post(sql, depositEntry(ctx, uid(), 5000));

      const settled = uid();
      await post(sql, withdrawalHoldEntry(ctx, settled, 3000));
      expect(await balanceOf(sql, user.accounts.cash)).toBe(2000);
      expect(await balanceOf(sql, user.accounts.hold)).toBe(3000);
      const clearing = await balanceOf(sql, system.psp_clearing);
      await post(sql, withdrawalSettleEntry(ctx, settled, 3000));
      expect(await balanceOf(sql, user.accounts.hold)).toBe(0);
      expect(await balanceOf(sql, system.psp_clearing)).toBe(clearing + 3000);

      const released = uid();
      await post(sql, withdrawalHoldEntry(ctx, released, 2000));
      await post(sql, withdrawalReleaseEntry(ctx, released, 2000));
      expect(await balanceOf(sql, user.accounts.cash)).toBe(2000);
      expect(await balanceOf(sql, user.accounts.hold)).toBe(0);
    });
  });

  it('mise 1 000 puis gain 1 800 : +800 net joueur, −800 net banque ; le remboursement rend 1 000', async () => {
    await withLedgerSql(async (sql) => {
      const { user, system, ctx } = await setup(sql);
      await post(sql, depositEntry(ctx, uid(), 10_000));
      const house0 = await balanceOf(sql, system.house);

      const won = uid();
      await post(sql, betStakeEntry(ctx, won, 1000));
      await post(sql, betWinEntry(ctx, won, 1800));
      expect(await balanceOf(sql, user.accounts.cash)).toBe(10_800);
      expect(await balanceOf(sql, system.house)).toBe(house0 - 800);

      const cancelled = uid();
      await post(sql, betStakeEntry(ctx, cancelled, 1000));
      expect(await balanceOf(sql, user.accounts.cash)).toBe(9800);
      await post(sql, betRefundEntry(ctx, cancelled, 1000));
      expect(await balanceOf(sql, user.accounts.cash)).toBe(10_800);
      expect(await balanceOf(sql, system.house)).toBe(house0 - 800);
    });
  });
});

describe('postEntry — refus et idempotence (critères 4 à 6, 10)', () => {
  it('solde insuffisant : insufficient_funds, aucune ligne, solde inchangé', async () => {
    await withLedgerSql(async (sql) => {
      const { user, ctx } = await setup(sql);
      await post(sql, depositEntry(ctx, uid(), 1000));
      const bet = uid();
      await expectLedgerError(post(sql, betStakeEntry(ctx, bet, 1001)), 'insufficient_funds');
      expect(await balanceOf(sql, user.accounts.cash)).toBe(1000);
      const left = await sql`SELECT 1 FROM ledger_entries WHERE ref_id = ${bet}`;
      expect(left).toHaveLength(0); // la transaction a été annulée en entier
      await post(sql, betStakeEntry(ctx, bet, 1000)); // la même mise, au bon montant, passe
      expect(await balanceOf(sql, user.accounts.cash)).toBe(0);
    });
  });

  it('même clé, même contenu : replayed et aucun solde ne bouge', async () => {
    await withLedgerSql(async (sql) => {
      const { user, ctx } = await setup(sql);
      const entry = depositEntry(ctx, uid(), 5000);
      const first = await post(sql, entry);
      const again = await post(sql, entry);
      expect(again).toEqual({ entryId: first.entryId, replayed: true });
      expect(await balanceOf(sql, user.accounts.cash)).toBe(5000);
      const n = await sql<{ n: number }[]>`
        SELECT count(*)::int AS n FROM ledger_entries WHERE idempotency_key = ${entry.idempotencyKey}`;
      expect(n[0]?.n).toBe(1);
    });
  });

  it('même clé, contenu différent (montant, référence, sens) : idempotency_conflict', async () => {
    await withLedgerSql(async (sql) => {
      const { user, ctx } = await setup(sql);
      const id = uid();
      await post(sql, depositEntry(ctx, id, 5000));
      await expectLedgerError(post(sql, depositEntry(ctx, id, 5001)), 'idempotency_conflict');
      const swapped: EntryInput = {
        ...depositEntry(ctx, id, 5000),
        postings: depositEntry(ctx, id, 5000).postings.map((p) => ({ ...p, amount: -p.amount })),
      };
      await expectLedgerError(post(sql, swapped), 'idempotency_conflict');
      const other: EntryInput = { ...depositEntry(ctx, id, 5000), refId: uid() };
      await expectLedgerError(post(sql, other), 'idempotency_conflict');
      expect(await balanceOf(sql, user.accounts.cash)).toBe(5000);
    });
  });

  it('écritures invalides : invalid_entry, sans aucun SQL (somme ≠ 0, un compte, montant non entier, nul, > 10^12, doublon, clé)', async () => {
    await withLedgerSql(async (sql) => {
      const { user, system } = await setup(sql);
      const base = {
        kind: 'deposit',
        refType: 'deposit',
        refId: uid(),
        idempotencyKey: `deposit:${uid()}:credit`,
      } as const;
      const cash = user.accounts.cash;
      const clearing = system.psp_clearing;
      const bad: Record<string, EntryInput['postings']> = {
        'somme ≠ 0': [
          { accountId: cash, amount: 100 },
          { accountId: clearing, amount: -99 },
        ],
        'un seul compte': [{ accountId: cash, amount: 100 }],
        'non entier': [
          { accountId: cash, amount: 1.5 },
          { accountId: clearing, amount: -1.5 },
        ],
        nul: [
          { accountId: cash, amount: 0 },
          { accountId: clearing, amount: 0 },
        ],
        '> 10^12': [
          { accountId: cash, amount: 1e12 + 1 },
          { accountId: clearing, amount: -(1e12 + 1) },
        ],
        'même compte deux fois': [
          { accountId: cash, amount: 100 },
          { accountId: cash, amount: -100 },
        ],
        'compte inconnu': [
          { accountId: cash, amount: 100 },
          { accountId: uid(), amount: -100 },
        ],
      };
      for (const [label, postings] of Object.entries(bad)) {
        await expectLedgerError(post(sql, { ...base, postings }), 'invalid_entry').catch(
          (e: unknown) => {
            throw new Error(`${label} : ${String(e)}`);
          },
        );
      }
      const ok = [
        { accountId: cash, amount: 100 },
        { accountId: clearing, amount: -100 },
      ];
      await expectLedgerError(
        post(sql, { ...base, idempotencyKey: 'Deposit:abc', postings: ok }),
        'invalid_entry',
      );
      await expectLedgerError(
        post(sql, { ...base, idempotencyKey: `deposit:${'a'.repeat(120)}`, postings: ok }),
        'invalid_entry',
      );
      await expectLedgerError(
        post(sql, { ...base, refId: 'pas-un-uuid', postings: ok }),
        'invalid_entry',
      );
      const none = await sql`SELECT 1 FROM ledger_entries WHERE ref_id = ${base.refId}`;
      expect(none).toHaveLength(0);
    });
  });

  it('postEntry ne fait pas confiance à un builder : un montant ≤ 0 est refusé avant toute écriture', async () => {
    await withLedgerSql(async (sql) => {
      const { ctx } = await setup(sql);
      expect(() => depositEntry(ctx, uid(), 0)).toThrow(LedgerError);
      expect(() => betStakeEntry(ctx, uid(), -5)).toThrow(LedgerError);
      expect(() => betWinEntry(ctx, uid(), 1.5)).toThrow(LedgerError);
    });
  });
});

describe('ajustement (critère 10)', () => {
  it('sans note : invalid_entry ; avec note : user_cash et adjustment seulement', async () => {
    await withLedgerSql(async (sql) => {
      const { user, system, ctx } = await setup(sql);
      const noNote = { ...adjustmentEntry(ctx, uid(), 'credit', 500, 'x') } as {
        note?: string;
      } & EntryInput;
      delete noNote.note;
      await expectLedgerError(post(sql, noNote), 'invalid_entry');

      const adj0 = await balanceOf(sql, system.adjustment);
      const credit = adjustmentEntry(ctx, uid(), 'credit', 500, 'Correction après vérification');
      const res = await post(sql, credit);
      expect(await balanceOf(sql, user.accounts.cash)).toBe(500);
      expect(await balanceOf(sql, system.adjustment)).toBe(adj0 - 500);
      const accounts = await sql<{ account_id: string }[]>`
        SELECT account_id FROM ledger_postings WHERE entry_id = ${res.entryId}`;
      expect(accounts.map((a) => a.account_id).sort()).toEqual(
        [user.accounts.cash, system.adjustment].sort(),
      );

      await post(sql, adjustmentEntry(ctx, uid(), 'debit', 200, 'Reprise d’un crédit erroné'));
      expect(await balanceOf(sql, user.accounts.cash)).toBe(300);
      await expectLedgerError(
        post(sql, adjustmentEntry(ctx, uid(), 'debit', 301, 'Trop élevé')),
        'insufficient_funds',
      );
      expect(await balanceOf(sql, user.accounts.cash)).toBe(300);
    });
  });
});

describe('postEntry — la transaction appartient à l’appelant', () => {
  it('un échec plus tard dans la transaction annule aussi l’écriture', async () => {
    await withLedgerSql(async (sql) => {
      const { user, ctx } = await setup(sql);
      await sql
        .begin(async (tx) => {
          await postEntry(tx, depositEntry(ctx, uid(), 5000));
          throw new Error('échec métier ultérieur');
        })
        .catch(() => undefined);
      expect(await balanceOf(sql, user.accounts.cash)).toBe(0);
    });
  });
});
