import type { Queryable } from '../../lib/db.ts';

/**
 * Invariants du grand livre (doc 07 § 6). UNE SEULE définition, partagée par `npm run check:invariants`
 * (tools/scripts/check-invariants.mjs), les tests et — dès L4 — le cron nocturne.
 *
 * Ce fichier doit rester exécutable par Node tel quel (suppression des types) : il n'importe que
 * des TYPES. Les requêtes ne renvoient que des identifiants et des sommes : aucune donnée personnelle.
 */

export interface InvariantResult {
  readonly id: string;
  readonly label: string;
  /** Au plus 20 écarts (identifiants uniquement). */
  readonly violations: readonly string[];
}

interface Row {
  v: string;
}

const LIMIT = 20;

export async function runInvariantChecks(sql: Queryable): Promise<InvariantResult[]> {
  const results: InvariantResult[] = [];
  const check = async (id: string, label: string, rows: Promise<readonly Row[]>) => {
    results.push({ id, label, violations: (await rows).map((r) => r.v) });
  };

  await check(
    'I1a',
    'Σ de toutes les lignes = 0',
    sql<Row[]>`
      SELECT 'total=' || sum(amount)::text AS v FROM ledger_postings HAVING sum(amount) <> 0`,
  );
  await check(
    'I1b',
    'Σ des lignes de chaque écriture = 0',
    sql<Row[]>`
      SELECT entry_id::text || ' (somme ' || sum(amount)::text || ')' AS v
        FROM ledger_postings GROUP BY entry_id HAVING sum(amount) <> 0 LIMIT ${LIMIT}`,
  );
  await check(
    'I2a',
    'solde = Σ des lignes ; version = nombre de lignes = dernier rang',
    sql<Row[]>`
      SELECT a.id::text AS v
        FROM ledger_accounts a
        LEFT JOIN (SELECT account_id, sum(amount) AS s, count(*) AS n, max(account_seq) AS mx
                     FROM ledger_postings GROUP BY account_id) p ON p.account_id = a.id
       WHERE a.balance <> coalesce(p.s, 0)
          OR a.version <> coalesce(p.n, 0)
          OR a.version <> coalesce(p.mx, 0)
       LIMIT ${LIMIT}`,
  );
  await check(
    'I2b',
    'balance_after = solde cumulé de chaque compte, ligne par ligne',
    sql<Row[]>`
      SELECT account_id::text || '#' || account_seq::text AS v
        FROM (SELECT account_id, account_seq, balance_after,
                     sum(amount) OVER (PARTITION BY account_id ORDER BY account_seq) AS running
                FROM ledger_postings) t
       WHERE balance_after <> running
       LIMIT ${LIMIT}`,
  );
  await check(
    'I3',
    'comptes joueur >= 0',
    sql<Row[]>`
      SELECT id::text AS v FROM ledger_accounts
       WHERE kind IN ('user_cash', 'user_withdraw_hold') AND balance < 0 LIMIT ${LIMIT}`,
  );
  await check(
    'I4',
    'chaque écriture a au moins 2 lignes, dans une seule devise',
    sql<Row[]>`
      SELECT e.id::text AS v
        FROM ledger_entries e
        LEFT JOIN ledger_postings p ON p.entry_id = e.id
        LEFT JOIN ledger_accounts a ON a.id = p.account_id
       GROUP BY e.id
      HAVING count(p.account_id) < 2 OR count(DISTINCT a.currency) <> 1
       LIMIT ${LIMIT}`,
  );
  await check(
    'I6a',
    'retraits : un seul blocage, au plus un règlement ou une libération, réservé jamais négatif',
    sql<Row[]>`
      SELECT e.ref_id::text AS v
        FROM ledger_entries e
        JOIN ledger_postings p ON p.entry_id = e.id
        JOIN ledger_accounts a ON a.id = p.account_id AND a.kind = 'user_withdraw_hold'
       WHERE e.ref_type = 'withdrawal'
       GROUP BY e.ref_id
      HAVING count(*) FILTER (WHERE e.kind = 'withdrawal_hold') <> 1
          OR count(*) FILTER (WHERE e.kind IN ('withdrawal_settle', 'withdrawal_release')) > 1
          OR sum(p.amount) < 0
          OR sum(p.amount) NOT IN (0, max(p.amount))
       LIMIT ${LIMIT}`,
  );
  await check(
    'I6b',
    'paris : une seule mise, au plus un gain ou un remboursement',
    sql<Row[]>`
      SELECT ref_id::text AS v
        FROM ledger_entries
       WHERE ref_type = 'bet'
       GROUP BY ref_id
      HAVING count(*) FILTER (WHERE kind = 'bet_stake') <> 1
          OR count(*) FILTER (WHERE kind IN ('bet_win', 'bet_refund')) > 1
       LIMIT ${LIMIT}`,
  );
  await check(
    'I6c',
    'paris instantanés : gain = ⌊mise × multiplicateur / 100⌋ et écriture correspondante ; LOST sans écriture de gain',
    sql<Row[]>`
      SELECT b.id::text AS v
        FROM bets b
       WHERE b.seed_id IS NOT NULL
         AND (
           (b.status = 'WON' AND (
              b.payout IS DISTINCT FROM (b.stake * b.cashed_m100 / 100)
              OR NOT EXISTS (
                SELECT 1 FROM ledger_entries e
                  JOIN ledger_postings p ON p.entry_id = e.id
                  JOIN ledger_accounts a ON a.id = p.account_id
                 WHERE e.ref_type = 'bet' AND e.ref_id = b.id AND e.kind = 'bet_win'
                   AND a.kind = 'user_cash' AND p.amount = b.payout)))
           OR (b.status = 'LOST' AND EXISTS (
                SELECT 1 FROM ledger_entries e
                 WHERE e.ref_type = 'bet' AND e.ref_id = b.id AND e.kind IN ('bet_win', 'bet_refund')))
           OR (b.status = 'REFUNDED' AND NOT EXISTS (
                SELECT 1 FROM ledger_entries e
                 WHERE e.ref_type = 'bet' AND e.ref_id = b.id AND e.kind = 'bet_refund'))
         )
       LIMIT ${LIMIT}`,
  );
  return results;
}

export function hasViolations(results: readonly InvariantResult[]): boolean {
  return results.some((r) => r.violations.length > 0);
}
