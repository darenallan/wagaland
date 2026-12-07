/**
 * Grand livre (doc 07). Types et constantes partagés entre l'API et le front.
 * Aucune logique d'écriture ici : seul `postEntry()` (apps/api, module wallet) écrit.
 */

/** Types d'écriture (doc 07 § 3). Doit rester aligné sur le CHECK `ledger_entries_kind_valid`. */
export const LEDGER_ENTRY_KINDS = [
  'deposit',
  'withdrawal_hold',
  'withdrawal_settle',
  'withdrawal_release',
  'bet_stake',
  'bet_win',
  'bet_refund',
  'adjustment',
] as const;
export type LedgerEntryKind = (typeof LEDGER_ENTRY_KINDS)[number];

/** Comptes (doc 07 § 2). */
export const USER_ACCOUNT_KINDS = ['user_cash', 'user_withdraw_hold'] as const;
export const SYSTEM_ACCOUNT_KINDS = ['house', 'psp_clearing', 'psp_fees', 'adjustment'] as const;
export type UserAccountKind = (typeof USER_ACCOUNT_KINDS)[number];
export type SystemAccountKind = (typeof SYSTEM_ACCOUNT_KINDS)[number];
export type LedgerAccountKind = UserAccountKind | SystemAccountKind;

/**
 * Types visibles dans l'historique du joueur (mouvements du solde DISPONIBLE).
 * `withdrawal_settle` n'y figure pas : il ne touche pas `user_cash` (doc 05 § 3 ter).
 */
export const WALLET_TRANSACTION_KINDS = [
  'deposit',
  'withdrawal_hold',
  'withdrawal_release',
  'bet_stake',
  'bet_win',
  'bet_refund',
  'adjustment',
] as const;
export type WalletTransactionKind = (typeof WALLET_TRANSACTION_KINDS)[number];

/** Garde-fou : valeur absolue maximale d'une ligne d'écriture (10¹² XOF). */
export const MAX_POSTING_AMOUNT = 1_000_000_000_000;

/** Bornes de la pagination de l'historique (doc 05 § 3 ter). */
export const TRANSACTIONS_DEFAULT_LIMIT = 20;
export const TRANSACTIONS_MAX_LIMIT = 50;

/** Forme d'une clé d'idempotence (doc 07 § 4) ; aucune donnée personnelle dedans. */
export const IDEMPOTENCY_KEY_PATTERN = /^[a-z_]+:[A-Za-z0-9-]{1,64}(?::[a-z_]+)?$/;
export const IDEMPOTENCY_KEY_MAX_LENGTH = 100;
