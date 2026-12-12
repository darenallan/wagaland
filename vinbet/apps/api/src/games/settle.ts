import type { Sql, Tx } from '../lib/db.ts';
import { getSystemAccounts, getUserAccounts } from '../modules/wallet/accounts.ts';
import { betRefundEntry, betWinEntry } from '../modules/wallet/operations.ts';
import { postEntry } from '../modules/wallet/post-entry.ts';

/** Décision de règlement d'un pari (doc 09 § 5). Produite par `decideBet` (shared) ou par le rattrapage. */
export type SettleDecision =
  | { readonly kind: 'WON'; readonly m100: number; readonly payout: number }
  | { readonly kind: 'LOST' }
  | { readonly kind: 'REFUNDED' };

export type SettleOutcome =
  | {
      readonly applied: true;
      readonly userId: string;
      readonly status: 'WON' | 'LOST' | 'REFUNDED';
    }
  | { readonly applied: false };

interface LockedBet {
  user_id: string;
  stake: number;
}

/**
 * Règle UN pari, une seule fois (doc 09 §§ 5 et 7). Appelée par le Durable Object ET par le cron de rattrapage :
 * même transaction, même garde.
 *
 * - Le pari est verrouillé (`FOR UPDATE`) tant qu'il est `PLACED` : un règlement concurrent attend, puis ne
 *   trouve plus rien (`applied: false`) — aucune écriture de grand livre en double.
 * - L'écriture (`bet_win` / `bet_refund`) et le changement d'état partent dans la même transaction ; les clés
 *   d'idempotence du grand livre sont la seconde ceinture.
 * - Aucun appel réseau dans la transaction.
 */
export async function settleBet(
  sql: Sql,
  betId: string,
  decision: SettleDecision,
): Promise<SettleOutcome> {
  return sql.begin((tx) => settleBetIn(tx, betId, decision));
}

/**
 * Variante transactionnelle de `settleBet` : l'appelant ouvre la transaction (paris instantanés, L7 : mise,
 * tirage et règlement valident ensemble). Même garde (`FOR UPDATE … WHERE status = 'PLACED'`).
 */
export async function settleBetIn(
  tx: Tx,
  betId: string,
  decision: SettleDecision,
): Promise<SettleOutcome> {
  const locked = await tx<LockedBet[]>`
    SELECT user_id, stake FROM bets WHERE id = ${betId} AND status = 'PLACED' FOR UPDATE`;
  const bet = locked[0];
  if (!bet) return { applied: false };

  if (decision.kind === 'LOST') {
    await tx`UPDATE bets SET status = 'LOST', settled_at = now() WHERE id = ${betId}`;
    return { applied: true, userId: bet.user_id, status: 'LOST' };
  }

  const ctx = {
    user: await getUserAccounts(tx, bet.user_id),
    system: await getSystemAccounts(tx),
  };
  if (decision.kind === 'WON') {
    const payout = decision.payout;
    const entry = await postEntry(tx, betWinEntry(ctx, betId, payout));
    await tx`
      UPDATE bets
         SET status = 'WON', cashed_m100 = ${decision.m100}, payout = ${payout},
             final_entry_id = ${entry.entryId}, settled_at = now()
       WHERE id = ${betId}`;
    return { applied: true, userId: bet.user_id, status: 'WON' };
  }
  const entry = await postEntry(tx, betRefundEntry(ctx, betId, bet.stake));
  await tx`
    UPDATE bets SET status = 'REFUNDED', final_entry_id = ${entry.entryId}, settled_at = now()
     WHERE id = ${betId}`;
  return { applied: true, userId: bet.user_id, status: 'REFUNDED' };
}
