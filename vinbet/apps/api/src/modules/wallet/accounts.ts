import type { SystemAccountKind } from '@vinbet/shared/ledger';
import type { Queryable } from '../../lib/db.ts';
import { LedgerError } from './errors.ts';

export interface UserAccounts {
  readonly cash: string;
  readonly hold: string;
}

export type SystemAccounts = Readonly<Record<SystemAccountKind, string>>;

/** Comptes d'un joueur (créés par la base avec l'utilisateur, doc 07 § 2). */
export async function getUserAccounts(sql: Queryable, userId: string): Promise<UserAccounts> {
  const rows = await sql<{ id: string; kind: string }[]>`
    SELECT id, kind FROM ledger_accounts
     WHERE user_id = ${userId} AND kind IN ('user_cash', 'user_withdraw_hold')`;
  const cash = rows.find((r) => r.kind === 'user_cash')?.id;
  const hold = rows.find((r) => r.kind === 'user_withdraw_hold')?.id;
  if (cash === undefined || hold === undefined)
    throw new LedgerError('invalid_entry', 'user_accounts_missing');
  return { cash, hold };
}

/** Comptes système (insérés par la migration). */
export async function getSystemAccounts(sql: Queryable): Promise<SystemAccounts> {
  const rows = await sql<{ id: string; kind: SystemAccountKind }[]>`
    SELECT id, kind FROM ledger_accounts WHERE user_id IS NULL`;
  const byKind = new Map(rows.map((r) => [r.kind, r.id]));
  const pick = (kind: SystemAccountKind): string => {
    const id = byKind.get(kind);
    if (id === undefined) throw new LedgerError('invalid_entry', `system_account_missing:${kind}`);
    return id;
  };
  return {
    house: pick('house'),
    psp_clearing: pick('psp_clearing'),
    psp_fees: pick('psp_fees'),
    adjustment: pick('adjustment'),
  };
}
