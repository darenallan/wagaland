import { decideBet, parseCrashConfig } from '@vinbet/shared/games/crash';
import type { Env } from '../env.ts';
import { settleStaleOpenBets } from '../games/instant.ts';
import { refundCancelledBets } from '../games/crash-room-core.ts';
import { cancelRound } from '../games/rounds.ts';
import { settleBet } from '../games/settle.ts';
import type { Sql } from '../lib/db.ts';
import { closeSql, createSql } from '../lib/db.ts';
import { createLogger, type Logger } from '../lib/logger.ts';

/** Une manche sans fin enregistrée depuis ce délai est annulée et remboursée (doc 09 § 8). */
export const STALLED_ROUND_MINUTES = 10;
/** Délai laissé à la salle pour régler elle-même une manche terminée avant le rattrapage. */
export const SETTLE_GRACE_SECONDS = 60;
const BATCH = 200;

export interface GameJobReport {
  readonly cancelled: number;
  readonly settled: number;
  readonly refunded: number;
  /** Parties « Chasse au trésor » abandonnées, encaissées ou remboursées (L7). */
  readonly expired: number;
}

/**
 * Cron `*\/5 * * * *` des jeux (doc 09 § 8, filet de sécurité de la salle) :
 *  (a) manche `BETTING`/`RUNNING` sans fin depuis 10 min → `CANCELLED` + alerte `round.stalled` ;
 *  (b) paris des manches annulées → remboursés, une fois chacun ;
 *  (c) paris `PLACED` d'une manche `ENDED` (terminée depuis plus de 60 s) → réglés de façon DÉTERMINISTE :
 *      encaissement automatique atteint (`auto ≤ résultat`) → `WON` à ce multiplicateur, sinon `LOST`.
 *  (d) parties `mines` sans action depuis `openTtlMs` → encaissées au palier atteint, ou remboursées (L7).
 * Même `settleBet` et même garde que la salle : aucun double règlement possible.
 */
export async function runGameJobs(env: Env): Promise<GameJobReport | null> {
  const log = createLogger(env.LOG_LEVEL, { job: 'game-cron' });
  const sql = createSql(env);
  try {
    return await runGameJobsWith(sql, log, env);
  } catch (err) {
    log.error('game.job_failed', { err });
    return null;
  } finally {
    await closeSql(sql);
  }
}

/** `env` absent : la reprise des parties de Chasse au trésor (qui dérive les graines) est ignorée. */
export async function runGameJobsWith(sql: Sql, log: Logger, env?: Env): Promise<GameJobReport> {
  let cancelled = 0;
  const stalled = await sql<{ id: string }[]>`
    SELECT id FROM game_rounds
     WHERE status IN ('BETTING', 'RUNNING')
       AND created_at < now() - make_interval(mins => ${STALLED_ROUND_MINUTES})`;
  for (const { id } of stalled) {
    if (await cancelRound(sql, id)) {
      cancelled += 1;
      log.warn('round.stalled', { roundId: id, reason: 'cron' });
    }
  }

  const refunded = await refundCancelledBets(sql, log, BATCH);

  let settled = 0;
  const open = await sql<
    {
      id: string;
      stake: number;
      auto_cashout_m100: number | null;
      result_m100: number;
      config: unknown;
    }[]
  >`
    SELECT b.id, b.stake, b.auto_cashout_m100, r.result_m100, r.config
      FROM bets b JOIN game_rounds r ON r.id = b.round_id
     WHERE b.status = 'PLACED' AND r.status = 'ENDED'
       AND r.ended_at < now() - make_interval(secs => ${SETTLE_GRACE_SECONDS})
     ORDER BY b.created_at LIMIT ${BATCH}`;
  for (const row of open) {
    const config = parseCrashConfig(row.config);
    if (config === null) {
      log.error('bet.settle_failed', { betId: row.id, reason: 'round_config_invalid' });
      continue;
    }
    const d = decideBet(
      {
        stake: row.stake,
        autoCashoutM100: row.auto_cashout_m100,
        maxPayout: config.maxPayout,
        capM100: config.capM100,
      },
      row.result_m100,
      null,
    );
    try {
      const out = await settleBet(
        sql,
        row.id,
        d.status === 'WON' ? { kind: 'WON', m100: d.m100, payout: d.payout } : { kind: 'LOST' },
      );
      if (out.applied) {
        settled += 1;
        if (d.status === 'WON' && d.payout >= 1_000_000) {
          log.warn('bet.large_win', { betId: row.id, payout: d.payout });
        }
      }
    } catch (err) {
      log.error('bet.settle_failed', { betId: row.id, err });
    }
  }
  const expired = env ? (await settleStaleOpenBets(sql, env, log)).expired : 0;
  return { cancelled, settled, refunded, expired };
}
