import type { Xof } from '@vinbet/shared/money';
import { isXof } from '@vinbet/shared/money';
import { MAX_POSTING_AMOUNT } from '@vinbet/shared/ledger';
import type { SystemAccounts, UserAccounts } from './accounts.ts';
import { LedgerError } from './errors.ts';
import type { EntryInput } from './post-entry.ts';

/**
 * Écritures exactes de chaque opération (doc 07 § 3). Fonctions PURES : elles construisent
 * l'écriture, `postEntry()` la poste. Montant `amount` = entier XOF > 0, signe porté par les lignes.
 */

function positive(amount: Xof): Xof {
  if (!isXof(amount) || amount <= 0 || amount > MAX_POSTING_AMOUNT) {
    throw new LedgerError('invalid_entry', 'amount');
  }
  return amount;
}

interface Ctx {
  readonly user: UserAccounts;
  readonly system: SystemAccounts;
}

/** Dépôt crédité (après `/verify/` = SUCCESS, garanti par l'appelant — L4). */
export function depositEntry(ctx: Ctx, depositId: string, amount: Xof): EntryInput {
  const a = positive(amount);
  return {
    kind: 'deposit',
    refType: 'deposit',
    refId: depositId,
    idempotencyKey: `deposit:${depositId}:credit`,
    postings: [
      { accountId: ctx.user.cash, amount: a },
      { accountId: ctx.system.psp_clearing, amount: -a },
    ],
  };
}

/** Blocage d'un retrait : disponible → réservé. */
export function withdrawalHoldEntry(ctx: Ctx, withdrawalId: string, amount: Xof): EntryInput {
  const a = positive(amount);
  return {
    kind: 'withdrawal_hold',
    refType: 'withdrawal',
    refId: withdrawalId,
    idempotencyKey: `withdrawal:${withdrawalId}:hold`,
    postings: [
      { accountId: ctx.user.cash, amount: -a },
      { accountId: ctx.user.hold, amount: a },
    ],
  };
}

/** Règlement d'un retrait (payout vérifié SUCCESS) : le réservé sort vers SasPay. */
export function withdrawalSettleEntry(ctx: Ctx, withdrawalId: string, amount: Xof): EntryInput {
  const a = positive(amount);
  return {
    kind: 'withdrawal_settle',
    refType: 'withdrawal',
    refId: withdrawalId,
    idempotencyKey: `withdrawal:${withdrawalId}:settle`,
    postings: [
      { accountId: ctx.user.hold, amount: -a },
      { accountId: ctx.system.psp_clearing, amount: a },
    ],
  };
}

/** Libération d'un retrait (refusé, échoué ou annulé) : le réservé revient au disponible. */
export function withdrawalReleaseEntry(ctx: Ctx, withdrawalId: string, amount: Xof): EntryInput {
  const a = positive(amount);
  return {
    kind: 'withdrawal_release',
    refType: 'withdrawal',
    refId: withdrawalId,
    idempotencyKey: `withdrawal:${withdrawalId}:release`,
    postings: [
      { accountId: ctx.user.hold, amount: -a },
      { accountId: ctx.user.cash, amount: a },
    ],
  };
}

/** Mise : le joueur paie la banque. */
export function betStakeEntry(ctx: Ctx, betId: string, stake: Xof): EntryInput {
  const s = positive(stake);
  return {
    kind: 'bet_stake',
    refType: 'bet',
    refId: betId,
    idempotencyKey: `bet:${betId}:stake`,
    postings: [
      { accountId: ctx.user.cash, amount: -s },
      { accountId: ctx.system.house, amount: s },
    ],
  };
}

/** Gain : paiement TOTAL (mise × multiplicateur, mise comprise) versé par la banque. */
export function betWinEntry(ctx: Ctx, betId: string, payout: Xof): EntryInput {
  const w = positive(payout);
  return {
    kind: 'bet_win',
    refType: 'bet',
    refId: betId,
    idempotencyKey: `bet:${betId}:win`,
    postings: [
      { accountId: ctx.system.house, amount: -w },
      { accountId: ctx.user.cash, amount: w },
    ],
  };
}

/** Annulation de manche : la mise est rendue. */
export function betRefundEntry(ctx: Ctx, betId: string, stake: Xof): EntryInput {
  const s = positive(stake);
  return {
    kind: 'bet_refund',
    refType: 'bet',
    refId: betId,
    idempotencyKey: `bet:${betId}:refund`,
    postings: [
      { accountId: ctx.system.house, amount: -s },
      { accountId: ctx.user.cash, amount: s },
    ],
  };
}

/**
 * Ajustement (back-office, L8) : correction manuelle auditée sur `user_cash` seulement.
 * `note` obligatoire (1 à 200 caractères, sans donnée personnelle). Corriger = ajouter une écriture.
 */
export function adjustmentEntry(
  ctx: Ctx,
  adjustmentId: string,
  direction: 'credit' | 'debit',
  amount: Xof,
  note: string,
): EntryInput {
  const a = positive(amount);
  const signed = direction === 'credit' ? a : -a;
  return {
    kind: 'adjustment',
    refType: 'adjustment',
    refId: adjustmentId,
    idempotencyKey: `adjustment:${adjustmentId}`,
    note,
    postings: [
      { accountId: ctx.user.cash, amount: signed },
      { accountId: ctx.system.adjustment, amount: -signed },
    ],
  };
}
