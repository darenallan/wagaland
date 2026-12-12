import { describe, expect, it } from 'vitest';
import {
  IDEMPOTENCY_KEY_PATTERN,
  LEDGER_ENTRY_KINDS,
  MAX_POSTING_AMOUNT,
  WALLET_TRANSACTION_KINDS,
} from './ledger.ts';

describe('grand livre — constantes partagées', () => {
  it("les types visibles par le joueur sont un sous-ensemble des types d'écriture, sans le règlement de retrait", () => {
    for (const kind of WALLET_TRANSACTION_KINDS) {
      expect((LEDGER_ENTRY_KINDS as readonly string[]).includes(kind)).toBe(true);
    }
    expect((WALLET_TRANSACTION_KINDS as readonly string[]).includes('withdrawal_settle')).toBe(
      false,
    );
  });

  it('le plafond d’une ligne est 10^12 et reste un entier sûr', () => {
    expect(MAX_POSTING_AMOUNT).toBe(10 ** 12);
    expect(Number.isSafeInteger(MAX_POSTING_AMOUNT)).toBe(true);
  });

  it("la forme des clés d'idempotence accepte les clés du doc 07 et refuse le reste", () => {
    for (const ok of [
      'deposit:6f1c2a3b-0000-4000-8000-000000000001:credit',
      'withdrawal:abc:hold',
      'bet:abc:stake',
      'adjustment:6f1c2a3b-0000-4000-8000-000000000001',
    ]) {
      expect(IDEMPOTENCY_KEY_PATTERN.test(ok)).toBe(true);
    }
    for (const bad of ['', 'deposit', 'Deposit:abc', 'deposit:+22670123456:credit', 'a:b c']) {
      expect(IDEMPOTENCY_KEY_PATTERN.test(bad)).toBe(false);
    }
  });
});
