import { WALLET_TRANSACTION_KINDS, type WalletTransactionKind } from '@vinbet/shared/ledger';
import { formatSignedXof, formatXof } from '@vinbet/shared/money';
import type { WalletTransaction } from '@vinbet/shared/schemas';
import { fr } from '#lib/i18n/fr.ts';

/** Libellé d'un type d'opération ; un type inconnu s'affiche « Opération » (jamais d'erreur). */
export function kindLabel(kind: string): string {
  return (WALLET_TRANSACTION_KINDS as readonly string[]).includes(kind)
    ? fr.portefeuille.kind[kind as WalletTransactionKind]
    : fr.portefeuille.kind.unknown;
}

/** Date et heure locales, `06/12/2026 18:02`. Le fuseau est paramétrable pour les tests. */
export function formatDateTime(iso: string, timeZone?: string): string {
  const parts = new Intl.DateTimeFormat('fr-FR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    ...(timeZone ? { timeZone } : {}),
  }).formatToParts(new Date(iso));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  return `${get('day')}/${get('month')}/${get('year')} ${get('hour')}:${get('minute')}`;
}

/** Phrase complète d'une ligne pour un lecteur d'écran. */
export function transactionAriaLabel(tx: WalletTransaction, timeZone?: string): string {
  return fr.portefeuille.rowLabel(
    kindLabel(tx.kind),
    tx.amount > 0 ? 'credit' : 'debit',
    formatXof(Math.abs(tx.amount)),
    formatDateTime(tx.createdAt, timeZone),
    formatXof(tx.balanceAfter),
  );
}

export { formatSignedXof };
