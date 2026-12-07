import { Hono } from 'hono';
import { TransactionsQuery } from '@vinbet/shared/schemas';
import type { Wallet, WalletTransaction, WalletTransactionsResponse } from '@vinbet/shared/schemas';
import type { WalletTransactionKind } from '@vinbet/shared/ledger';
import type { HonoEnv } from '../../env.ts';
import { bytesToBase64Url } from '../../lib/crypto.ts';
import { withDb } from '../../lib/db-middleware.ts';
import { AppError } from '../../lib/errors.ts';
import { readLimit } from '../../lib/rate-limit.ts';
import { parseQuery } from '../../lib/validate.ts';
import { requireActive, requireSession } from '../auth/session.ts';

/**
 * Portefeuille du joueur (doc 05 § 3 ter) : LECTURE seule, `no-store`, uniquement les comptes de la
 * session (aucun identifiant de compte ou d'utilisateur n'est accepté du client). Les écritures du
 * grand livre viennent des lots L4 à L6, côté serveur, par `postEntry()`.
 */
export const walletRoutes = new Hono<HonoEnv>();

walletRoutes.use('*', readLimit, withDb, requireSession, requireActive);

walletRoutes.get('/', async (c) => {
  const sql = c.get('sql');
  // Une seule requête : `available` et `onHold` viennent du même instantané.
  const rows = await sql<{ kind: string; balance: number }[]>`
    SELECT kind, balance FROM ledger_accounts
     WHERE user_id = ${c.get('auth').user.id} AND kind IN ('user_cash', 'user_withdraw_hold')`;
  const balanceOf = (kind: string): number => rows.find((r) => r.kind === kind)?.balance ?? 0;
  const wallet: Wallet = {
    currency: 'XOF',
    available: balanceOf('user_cash'),
    onHold: balanceOf('user_withdraw_hold'),
    asOf: new Date().toISOString(),
  };
  return c.json(wallet);
});

/** Curseur opaque : le rang (`account_seq`) de la dernière ligne renvoyée, en base64url. */
function encodeCursor(seq: number): string {
  return bytesToBase64Url(new TextEncoder().encode(String(seq)));
}

function decodeCursor(cursor: string): number {
  try {
    const padded = cursor.replace(/-/g, '+').replace(/_/g, '/');
    const text = atob(padded.padEnd(Math.ceil(padded.length / 4) * 4, '='));
    if (!/^[1-9][0-9]{0,14}$/.test(text)) throw new Error('curseur');
    return Number(text);
  } catch {
    throw new AppError('validation_failed', { details: { fields: ['cursor'] } });
  }
}

interface TransactionRow {
  id: string;
  kind: WalletTransactionKind;
  amount: number;
  balance_after: number;
  account_seq: number;
  created_at: Date;
}

walletRoutes.get('/transactions', async (c) => {
  const { limit, cursor } = parseQuery(c, TransactionsQuery);
  const before = cursor === undefined ? null : decodeCursor(cursor);
  const sql = c.get('sql');

  const rows = await sql<TransactionRow[]>`
    SELECT e.id, e.kind, p.amount, p.balance_after, p.account_seq, e.created_at
      FROM ledger_postings p
      JOIN ledger_entries e ON e.id = p.entry_id
     WHERE p.account_id = (SELECT id FROM ledger_accounts
                            WHERE user_id = ${c.get('auth').user.id} AND kind = 'user_cash')
       ${before === null ? sql`` : sql`AND p.account_seq < ${before}`}
     ORDER BY p.account_seq DESC
     LIMIT ${limit + 1}`;

  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  const items: WalletTransaction[] = page.map((r) => ({
    id: r.id,
    kind: r.kind,
    amount: r.amount,
    balanceAfter: r.balance_after,
    createdAt: r.created_at.toISOString(),
  }));
  const body: WalletTransactionsResponse = {
    items,
    nextCursor: rows.length > limit && last ? encodeCursor(last.account_seq) : null,
  };
  return c.json(body);
});
