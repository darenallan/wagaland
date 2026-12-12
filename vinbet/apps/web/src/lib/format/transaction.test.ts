import { WALLET_TRANSACTION_KINDS } from '@vinbet/shared/ledger';
import type { WalletTransaction } from '@vinbet/shared/schemas';
import { describe, expect, it } from 'vitest';
import { fr } from '#lib/i18n/fr.ts';
import { formatDateTime, kindLabel, transactionAriaLabel } from './transaction.ts';

const tx: WalletTransaction = {
  id: '6f1c2a3b-0000-4000-8000-000000000001',
  kind: 'deposit',
  amount: 5000,
  balanceAfter: 12500,
  createdAt: '2026-12-06T18:02:11.482Z',
};

const norm = (t: string) => t.replace(/\s/g, ' ');

describe('format des opérations du portefeuille', () => {
  it('chaque type visible a un libellé français, un type inconnu devient « Opération »', () => {
    for (const kind of WALLET_TRANSACTION_KINDS) {
      expect(kindLabel(kind)).toBe(fr.portefeuille.kind[kind]);
      expect(kindLabel(kind)).not.toBe(fr.portefeuille.kind.unknown);
    }
    expect(kindLabel('bonus_inconnu')).toBe('Opération');
  });

  it('date et heure au format 06/12/2026 18:02', () => {
    expect(formatDateTime(tx.createdAt, 'UTC')).toBe('06/12/2026 18:02');
    expect(formatDateTime('2026-12-06T00:05:00Z', 'UTC')).toBe('06/12/2026 00:05');
  });

  it('la phrase de lecteur d’écran porte le sens (plus / moins), la date et le solde', () => {
    expect(norm(transactionAriaLabel(tx, 'UTC'))).toBe(
      'Dépôt, plus 5 000 FCFA, 06/12/2026 18:02, solde 12 500 FCFA',
    );
    expect(norm(transactionAriaLabel({ ...tx, kind: 'bet_stake', amount: -1000 }, 'UTC'))).toBe(
      'Mise, moins 1 000 FCFA, 06/12/2026 18:02, solde 12 500 FCFA',
    );
  });
});
