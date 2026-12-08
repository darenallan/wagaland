import type { Sql } from '../src/lib/db.ts';
import { refundCancelledBets } from '../src/games/crash-room-core.ts';
import { createLogger } from '../src/lib/logger.ts';

/** Annule les manches ouvertes et rembourse leurs paris (aucune suppression : manches et paris sont en ajout seul). */
export async function cancelRoundsForTests(sql: Sql): Promise<void> {
  await sql`UPDATE game_rounds SET status = 'CANCELLED' WHERE status IN ('BETTING', 'RUNNING')`;
  await refundCancelledBets(sql, createLogger('error'), 10_000);
}
