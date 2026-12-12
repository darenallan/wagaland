import * as v from 'valibot';
import {
  TRANSACTIONS_DEFAULT_LIMIT,
  TRANSACTIONS_MAX_LIMIT,
  WALLET_TRANSACTION_KINDS,
} from '../ledger.ts';

const xof = v.pipe(v.number(), v.safeInteger());

/** Portefeuille du joueur (doc 05 § 3 ter) : montants en entiers XOF. */
export const Wallet = v.strictObject({
  currency: v.literal('XOF'),
  available: v.pipe(xof, v.minValue(0)),
  onHold: v.pipe(xof, v.minValue(0)),
  asOf: v.pipe(v.string(), v.isoTimestamp()),
});
export type Wallet = v.InferOutput<typeof Wallet>;

/**
 * Une écriture ayant modifié le solde disponible. `kind` est volontairement une chaîne libre en
 * LECTURE côté front (un type inconnu s'affiche « Opération ») ; l'API n'émet que les types connus.
 */
export const WalletTransaction = v.strictObject({
  id: v.pipe(v.string(), v.uuid()),
  kind: v.picklist(WALLET_TRANSACTION_KINDS),
  amount: v.pipe(
    xof,
    v.check((n) => n !== 0, 'montant nul interdit'),
  ),
  balanceAfter: v.pipe(xof, v.minValue(0)),
  createdAt: v.pipe(v.string(), v.isoTimestamp()),
});
export type WalletTransaction = v.InferOutput<typeof WalletTransaction>;

export const CURSOR_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

export const WalletTransactionsResponse = v.strictObject({
  items: v.array(WalletTransaction),
  nextCursor: v.nullable(v.pipe(v.string(), v.regex(CURSOR_PATTERN))),
});
export type WalletTransactionsResponse = v.InferOutput<typeof WalletTransactionsResponse>;

/** Paramètres de `GET /api/wallet/transactions` (chaînes de l'URL). Les autres paramètres sont ignorés. */
export const TransactionsQuery = v.object({
  limit: v.optional(
    v.pipe(
      v.string(),
      v.regex(/^[0-9]{1,2}$/),
      v.transform(Number),
      v.minValue(1),
      v.maxValue(TRANSACTIONS_MAX_LIMIT),
    ),
    String(TRANSACTIONS_DEFAULT_LIMIT),
  ),
  cursor: v.optional(v.pipe(v.string(), v.regex(CURSOR_PATTERN))),
});
export type TransactionsQuery = v.InferOutput<typeof TransactionsQuery>;
