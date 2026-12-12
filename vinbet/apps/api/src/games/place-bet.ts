import { parseCrashConfig, type CrashConfig, type GameErrorCode } from '@vinbet/shared/games/crash';
import type { Sql } from '../lib/db.ts';
import { getSystemAccounts, getUserAccounts } from '../modules/wallet/accounts.ts';
import { LedgerError } from '../modules/wallet/errors.ts';
import { betStakeEntry } from '../modules/wallet/operations.ts';
import { postEntry } from '../modules/wallet/post-entry.ts';

/** Pari tel que renvoyé au joueur (jamais de solde). */
export interface PlacedBet {
  readonly id: string;
  readonly userId: string;
  readonly stake: number;
  readonly autoCashoutM100: number | null;
  readonly status: 'PLACED' | 'WON' | 'LOST' | 'REFUNDED';
  readonly cashedM100: number | null;
  readonly payout: number | null;
  readonly roundId: string | null;
}

export type PlaceBetResult =
  | { readonly ok: true; readonly bet: PlacedBet; readonly replayed: boolean }
  /** `session_invalid` : la session ou le compte n'est plus valide, l'appelant ferme la socket. */
  | { readonly ok: false; readonly code: GameErrorCode | 'session_invalid' };

export interface PlaceBetArgs {
  readonly userId: string;
  readonly sessionId: string;
  readonly roundId: string;
  readonly clientRef: string;
  readonly stake: number;
  readonly autoCashoutM100: number | null;
  /** Identifiant du pari, choisi par l'appelant (la clé d'idempotence de la mise en dérive). */
  readonly betId: string;
}

interface BetRow {
  id: string;
  user_id: string;
  stake: number;
  auto_cashout_m100: number | null;
  status: PlacedBet['status'];
  cashed_m100: number | null;
  payout: number | null;
  round_id: string | null;
}

const toBet = (r: BetRow): PlacedBet => ({
  id: r.id,
  userId: r.user_id,
  stake: r.stake,
  autoCashoutM100: r.auto_cashout_m100,
  status: r.status,
  cashedM100: r.cashed_m100,
  payout: r.payout,
  roundId: r.round_id,
});

/** Sortie anticipée de la transaction : annule tout (rien n'est débité ni créé). */
class Refusal extends Error {
  constructor(readonly code: GameErrorCode | 'session_invalid') {
    super(code);
  }
}

function inRange(config: CrashConfig, stake: number, auto: number | null): boolean {
  if (!Number.isSafeInteger(stake) || stake < config.minBet || stake > config.maxBet) return false;
  if (auto === null) return true;
  return Number.isSafeInteger(auto) && auto >= config.minAutoCashoutM100 && auto <= config.capM100;
}

function pgConstraint(err: unknown): string | null {
  const e = err as { code?: unknown; constraint_name?: unknown } | null;
  return typeof e === 'object' &&
    e !== null &&
    e.code === '23505' &&
    typeof e.constraint_name === 'string'
    ? e.constraint_name
    : null;
}

/**
 * Placement d'un pari (doc 09 § 5) : UNE transaction.
 *
 *  1. session valide et joueur `ACTIVE` (relus ici, pas seulement à l'ouverture de la socket) ;
 *  2. manche lue `FOR SHARE` : `BETTING` et `betting_ends_at` non dépassé, sinon `round_closed` ;
 *     le passage à `RUNNING` (UPDATE) attend les placements en cours ;
 *  3. jeu `live`, bornes de mise et d'encaissement automatique (instantané de la manche) ;
 *  4. mise débitée par le grand livre (`insufficient_funds` annule tout), puis ligne `bets`.
 *
 * Le joueur n'est informé « accepté » qu'après le `COMMIT` (l'appelant). Rejeu d'un `clientRef` = le même pari.
 */
export async function placeBet(sql: Sql, args: PlaceBetArgs): Promise<PlaceBetResult> {
  try {
    return await sql.begin(async (tx): Promise<PlaceBetResult> => {
      const valid = await tx<{ ok: number }[]>`
        SELECT 1 AS ok
          FROM sessions s JOIN users u ON u.id = s.user_id
         WHERE s.id = ${args.sessionId} AND s.user_id = ${args.userId}
           AND s.revoked_at IS NULL AND now() < s.idle_expires_at AND now() < s.absolute_expires_at
           AND u.status = 'ACTIVE'`;
      if (valid.length === 0) throw new Refusal('session_invalid');

      const replay = await tx<BetRow[]>`
        SELECT id, user_id, stake, auto_cashout_m100, status, cashed_m100, payout, round_id
          FROM bets WHERE user_id = ${args.userId} AND client_ref = ${args.clientRef}`;
      if (replay[0]) return { ok: true, bet: toBet(replay[0]), replayed: true };

      const rounds = await tx<
        { status: string; open: boolean; config: unknown; game_id: string; game_status: string }[]
      >`
        SELECT r.status, (r.betting_ends_at > now()) AS open, r.config, r.game_id, g.status AS game_status
          FROM game_rounds r JOIN games g ON g.id = r.game_id
         WHERE r.id = ${args.roundId}
           FOR SHARE OF r`;
      const round = rounds[0];
      if (round?.status !== 'BETTING' || !round.open) throw new Refusal('round_closed');
      if (round.game_status !== 'live') throw new Refusal('game_unavailable');

      const config = parseCrashConfig(round.config);
      if (config === null) throw new Refusal('game_unavailable');
      if (!inRange(config, args.stake, args.autoCashoutM100)) throw new Refusal('bet_out_of_range');

      const already = await tx<{ id: string }[]>`
        SELECT id FROM bets WHERE round_id = ${args.roundId} AND user_id = ${args.userId}`;
      if (already.length > 0) {
        // Un placement concurrent de la MÊME `clientRef` vient de valider : c'est un rejeu, pas un second pari.
        const same = await tx<BetRow[]>`
          SELECT id, user_id, stake, auto_cashout_m100, status, cashed_m100, payout, round_id
            FROM bets WHERE user_id = ${args.userId} AND client_ref = ${args.clientRef}`;
        if (same[0]) return { ok: true, bet: toBet(same[0]), replayed: true };
        throw new Refusal('already_bet');
      }

      const ctx = {
        user: await getUserAccounts(tx, args.userId),
        system: await getSystemAccounts(tx),
      };
      const entry = await postEntry(tx, betStakeEntry(ctx, args.betId, args.stake));
      const rows = await tx<BetRow[]>`
        INSERT INTO bets (id, user_id, game_id, round_id, client_ref, stake, auto_cashout_m100, stake_entry_id)
        VALUES (${args.betId}, ${args.userId}, ${round.game_id}, ${args.roundId}, ${args.clientRef},
                ${args.stake}, ${args.autoCashoutM100}, ${entry.entryId})
        RETURNING id, user_id, stake, auto_cashout_m100, status, cashed_m100, payout, round_id`;
      const row = rows[0];
      if (!row) throw new Error('bet_not_created');
      return { ok: true, bet: toBet(row), replayed: false };
    });
  } catch (err) {
    if (err instanceof Refusal) return { ok: false, code: err.code };
    if (err instanceof LedgerError && err.code === 'insufficient_funds') {
      return { ok: false, code: 'insufficient_funds' };
    }
    // Course sur la même `clientRef` ou sur « un pari par manche » : la transaction est annulée (rien de débité).
    const constraint = pgConstraint(err);
    if (constraint === 'bets_client_ref_key' || constraint === 'bets_one_per_round') {
      // Le même `clientRef` joué deux fois de front peut buter sur l'un ou l'autre index : si ce pari existe, c'est un rejeu.
      const rows = await sql<BetRow[]>`
        SELECT id, user_id, stake, auto_cashout_m100, status, cashed_m100, payout, round_id
          FROM bets WHERE user_id = ${args.userId} AND client_ref = ${args.clientRef}`;
      if (rows[0]) return { ok: true, bet: toBet(rows[0]), replayed: true };
      if (constraint === 'bets_one_per_round') return { ok: false, code: 'already_bet' };
    }
    throw err;
  }
}
