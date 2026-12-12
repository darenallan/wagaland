import { env } from 'cloudflare:workers';
import type { Env } from '../src/env.ts';
import { closeSql, createSql, type Sql, type Tx } from '../src/lib/db.ts';
import {
  getSystemAccounts,
  getUserAccounts,
  type SystemAccounts,
  type UserAccounts,
} from '../src/modules/wallet/accounts.ts';
import { postEntry, type EntryInput, type PostedEntry } from '../src/modules/wallet/post-entry.ts';

/** Connexion dédiée aux tests du grand livre (plus de connexions que l'application, pour la concurrence). */
export async function withLedgerSql<T>(fn: (sql: Sql) => Promise<T>, max = 10): Promise<T> {
  const sql = createSql(env as unknown as Env, { max });
  try {
    return await fn(sql);
  } finally {
    await closeSql(sql);
  }
}

let counter = 0;

/** Crée un utilisateur (ses 2 comptes naissent avec lui, par trigger) avec un numéro unique. */
export async function createTestUser(sql: Sql): Promise<{ id: string; accounts: UserAccounts }> {
  counter += 1;
  const phone = `+22671${String(Math.floor(Math.random() * 1e6)).padStart(6, '0')}${counter % 10}`;
  const rows = await sql<{ id: string }[]>`
    INSERT INTO users (phone_e164, country_iso2) VALUES (${phone.slice(0, 13)}, 'BF') RETURNING id`;
  const id = rows[0]?.id ?? '';
  return { id, accounts: await getUserAccounts(sql, id) };
}

export async function systemAccounts(sql: Sql): Promise<SystemAccounts> {
  return getSystemAccounts(sql);
}

/** Poste une écriture dans sa propre transaction (comme le ferait une route). */
export function post(sql: Sql, entry: EntryInput): Promise<PostedEntry> {
  return sql.begin((tx) => postEntry(tx, entry));
}

export async function balances(
  sql: Sql,
  accountIds: readonly string[],
): Promise<Record<string, number>> {
  const rows = await sql<{ id: string; balance: number }[]>`
    SELECT id, balance FROM ledger_accounts WHERE id IN ${sql(accountIds)}`;
  return Object.fromEntries(rows.map((r) => [r.id, r.balance]));
}

export async function balanceOf(sql: Sql, accountId: string): Promise<number> {
  return (await balances(sql, [accountId]))[accountId] ?? Number.NaN;
}

export type { Tx };

/** UUID v4 aléatoire (aucune donnée personnelle). */
export function uid(): string {
  return crypto.randomUUID();
}
