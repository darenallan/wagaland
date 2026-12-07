import * as v from 'valibot';
import { describe, expect, it } from 'vitest';
import {
  TransactionsQuery,
  Wallet,
  WalletTransaction,
  WalletTransactionsResponse,
} from './wallet.ts';

const tx = {
  id: '6f1c2a3b-0000-4000-8000-000000000001',
  kind: 'deposit',
  amount: 5000,
  balanceAfter: 12500,
  createdAt: '2026-12-06T18:02:11.482Z',
};

describe('schémas du portefeuille', () => {
  it('Wallet : entiers XOF seulement', () => {
    const ok = { currency: 'XOF', available: 12500, onHold: 0, asOf: tx.createdAt };
    expect(v.safeParse(Wallet, ok).success).toBe(true);
    expect(v.safeParse(Wallet, { ...ok, available: 12.5 }).success).toBe(false);
    expect(v.safeParse(Wallet, { ...ok, available: -1 }).success).toBe(false);
    expect(v.safeParse(Wallet, { ...ok, currency: 'EUR' }).success).toBe(false);
    expect(v.safeParse(Wallet, { ...ok, accountId: 'x' }).success).toBe(false);
  });

  it('WalletTransaction : montant signé non nul, type connu, aucun champ en plus', () => {
    expect(v.safeParse(WalletTransaction, tx).success).toBe(true);
    expect(v.safeParse(WalletTransaction, { ...tx, amount: -1000 }).success).toBe(true);
    expect(v.safeParse(WalletTransaction, { ...tx, amount: 0 }).success).toBe(false);
    expect(v.safeParse(WalletTransaction, { ...tx, kind: 'withdrawal_settle' }).success).toBe(
      false,
    );
    expect(v.safeParse(WalletTransaction, { ...tx, note: 'x' }).success).toBe(false);
  });

  it('la liste accepte un curseur opaque ou null', () => {
    expect(
      v.safeParse(WalletTransactionsResponse, { items: [tx], nextCursor: 'MTI' }).success,
    ).toBe(true);
    expect(v.safeParse(WalletTransactionsResponse, { items: [], nextCursor: null }).success).toBe(
      true,
    );
    expect(v.safeParse(WalletTransactionsResponse, { items: [], nextCursor: 'a;b' }).success).toBe(
      false,
    );
  });

  it('TransactionsQuery : défaut 20, bornes 1 à 50, curseur strict', () => {
    const parse = (q: Record<string, string>) => v.safeParse(TransactionsQuery, q);
    expect(parse({})).toMatchObject({ success: true, output: { limit: 20 } });
    expect(parse({ limit: '50' })).toMatchObject({ success: true, output: { limit: 50 } });
    for (const limit of ['0', '51', 'abc', '-1', '1.5', '100', '']) {
      expect(parse({ limit }).success).toBe(false);
    }
    expect(parse({ cursor: 'a'.repeat(64) }).success).toBe(true);
    expect(parse({ cursor: 'a'.repeat(65) }).success).toBe(false);
    expect(parse({ cursor: 'a;b' }).success).toBe(false);
    // les paramètres inconnus sont ignorés
    expect(parse({ userId: 'x' }).success).toBe(true);
  });
});
