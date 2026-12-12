import {
  IDEMPOTENCY_KEY_MAX_LENGTH,
  IDEMPOTENCY_KEY_PATTERN,
  LEDGER_ENTRY_KINDS,
  MAX_POSTING_AMOUNT,
  type LedgerEntryKind,
} from '@vinbet/shared/ledger';
import { isXof, type Xof } from '@vinbet/shared/money';
import type { Tx } from '../../lib/db.ts';
import { LedgerError } from './errors.ts';

/** Ligne d'une écriture : montant signé (positif = augmente le solde du compte), entier XOF, ≠ 0. */
export interface PostingInput {
  readonly accountId: string;
  readonly amount: Xof;
}

export interface EntryInput {
  readonly kind: LedgerEntryKind;
  readonly refType: string;
  readonly refId: string;
  readonly idempotencyKey: string;
  readonly note?: string;
  readonly postings: readonly PostingInput[];
}

export interface PostedEntry {
  readonly entryId: string;
  /** `true` : la clé d'idempotence existait déjà, aucun solde n'a bougé. */
  readonly replayed: boolean;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const REF_TYPE = /^[a-z_]{2,30}$/;

/** Validation en amont, avant tout SQL (doc 07 § 4, règle 2). Lève `invalid_entry`. */
function validate(entry: EntryInput): void {
  const bad = (detail: string): never => {
    throw new LedgerError('invalid_entry', detail);
  };
  if (!(LEDGER_ENTRY_KINDS as readonly string[]).includes(entry.kind)) bad('kind');
  if (!REF_TYPE.test(entry.refType)) bad('ref_type');
  if (!UUID.test(entry.refId)) bad('ref_id');
  if (
    entry.idempotencyKey.length > IDEMPOTENCY_KEY_MAX_LENGTH ||
    !IDEMPOTENCY_KEY_PATTERN.test(entry.idempotencyKey)
  ) {
    bad('idempotency_key');
  }
  if (entry.kind === 'adjustment') {
    if (entry.note === undefined || entry.note.length < 1 || entry.note.length > 200) bad('note');
  } else if (entry.note !== undefined && (entry.note.length < 1 || entry.note.length > 200)) {
    bad('note');
  }
  if (entry.postings.length < 2) bad('postings_count');
  const ids = new Set<string>();
  let sum = 0;
  for (const p of entry.postings) {
    if (!UUID.test(p.accountId)) bad('account_id');
    if (ids.has(p.accountId)) bad('duplicate_account');
    ids.add(p.accountId);
    if (!isXof(p.amount) || p.amount === 0 || Math.abs(p.amount) > MAX_POSTING_AMOUNT) {
      bad('amount');
    }
    sum += p.amount; // ≤ 4 lignes de ≤ 10^12 : reste un entier sûr
  }
  if (sum !== 0) bad('unbalanced');
}

interface ExistingEntry {
  id: string;
  kind: string;
  ref_type: string;
  ref_id: string;
  note: string | null;
}

/** Même clé déjà postée : renvoie l'écriture si le contenu est identique, sinon `idempotency_conflict`. */
async function replay(tx: Tx, entry: EntryInput): Promise<PostedEntry> {
  const rows = await tx<ExistingEntry[]>`
    SELECT id, kind, ref_type, ref_id, note FROM ledger_entries
     WHERE idempotency_key = ${entry.idempotencyKey}`;
  const existing = rows[0];
  if (!existing) throw new LedgerError('invalid_entry', 'replay_not_found');
  const lines = await tx<{ account_id: string; amount: number }[]>`
    SELECT account_id, amount FROM ledger_postings WHERE entry_id = ${existing.id}`;
  const same =
    existing.kind === entry.kind &&
    existing.ref_type === entry.refType &&
    existing.ref_id === entry.refId &&
    (existing.note ?? null) === (entry.note ?? null) &&
    lines.length === entry.postings.length &&
    entry.postings.every((p) =>
      lines.some((l) => l.account_id === p.accountId && l.amount === p.amount),
    );
  if (!same) throw new LedgerError('idempotency_conflict');
  return { entryId: existing.id, replayed: true };
}

function isInsufficientFunds(err: unknown): boolean {
  const e = err as { code?: unknown; constraint_name?: unknown } | null;
  return (
    typeof e === 'object' &&
    e !== null &&
    e.code === '23514' &&
    e.constraint_name === 'ledger_accounts_nonneg'
  );
}

/**
 * LA SEULE porte d'écriture du grand livre (DF-30, doc 07 § 4).
 *
 * - `tx` est une transaction ouverte par l'appelant : on ne fait ni BEGIN ni COMMIT, le changement
 *   d'état métier et l'écriture se valident ou s'annulent ensemble. Aucun appel réseau dedans.
 * - Idempotence : même clé + même contenu → `replayed: true`, aucun solde ne bouge.
 * - Verrous : comptes verrouillés par `id` croissant (pas d'interblocage), lignes insérées dans le
 *   même ordre. Le solde est mis à jour PAR LA BASE (trigger), jamais par ce code.
 * - Débit refusé (solde joueur < 0) → `LedgerError('insufficient_funds')` : l'appelant annule sa transaction.
 */
export async function postEntry(tx: Tx, entry: EntryInput): Promise<PostedEntry> {
  validate(entry);

  const inserted = await tx<{ id: string }[]>`
    INSERT INTO ledger_entries (kind, ref_type, ref_id, idempotency_key, note)
    VALUES (${entry.kind}, ${entry.refType}, ${entry.refId}, ${entry.idempotencyKey}, ${entry.note ?? null})
    ON CONFLICT (idempotency_key) DO NOTHING
    RETURNING id`;
  const created = inserted[0];
  if (!created) return replay(tx, entry);

  const ordered = [...entry.postings].sort((a, b) =>
    a.accountId < b.accountId ? -1 : a.accountId > b.accountId ? 1 : 0,
  );
  const locked = await tx<{ id: string }[]>`
    SELECT id FROM ledger_accounts
     WHERE id IN ${tx(ordered.map((p) => p.accountId))}
     ORDER BY id
       FOR UPDATE`;
  if (locked.length !== ordered.length) throw new LedgerError('invalid_entry', 'unknown_account');

  try {
    for (const p of ordered) {
      await tx`
        INSERT INTO ledger_postings (entry_id, account_id, amount)
        VALUES (${created.id}, ${p.accountId}, ${p.amount})`;
    }
  } catch (err) {
    if (isInsufficientFunds(err)) throw new LedgerError('insufficient_funds');
    throw err;
  }
  return { entryId: created.id, replayed: false };
}
