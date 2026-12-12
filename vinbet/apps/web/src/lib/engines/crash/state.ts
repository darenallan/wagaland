import type {
  BetView,
  CrashLimits,
  GameErrorCode,
  HistoryItem,
  RoundView,
  ServerMessage,
} from '@vinbet/shared/games/crash';

/**
 * État affiché par le jeu crash (doc 11 § 2 sexies). Le front ne contient AUCUNE règle : cet état est le reflet
 * des messages du serveur, appliqués par `reduce` (fonction pure, testée sans navigateur).
 */

export type Connection = 'connecting' | 'online' | 'reconnecting' | 'failed' | 'replaced';

export interface RoomView {
  readonly connection: Connection;
  /** `true` : le serveur annonce que le jeu n'accepte plus de manche (maintenance). */
  readonly maintenance: boolean;
  readonly limits: CrashLimits | null;
  readonly rateMicro: number;
  readonly round: RoundView | null;
  readonly myBet: BetView | null;
  readonly history: readonly HistoryItem[];
  readonly bets: { readonly count: number; readonly total: number };
  /** Dernier refus d'un pari / d'un encaissement (affiché, puis effacé à l'action suivante). */
  readonly betError: GameErrorCode | null;
  readonly cashoutError: GameErrorCode | null;
  /** Incrémenté quand le solde doit être relu (`GET /api/wallet`). */
  readonly walletTick: number;
}

export const INITIAL_VIEW: RoomView = {
  connection: 'connecting',
  maintenance: false,
  limits: null,
  rateMicro: 0,
  round: null,
  myBet: null,
  history: [],
  bets: { count: 0, total: 0 },
  betError: null,
  cashoutError: null,
  walletTick: 0,
};

const HISTORY_SIZE = 20;

/** Applique un message du serveur. */
export function reduce(view: RoomView, message: ServerMessage): RoomView {
  switch (message.t) {
    case 'hello':
      return {
        ...view,
        connection: 'online',
        maintenance: false,
        limits: message.limits,
        rateMicro: message.rateMicro,
        round: message.round,
        myBet: message.myBet,
        history: message.history,
        bets: message.bets,
        betError: null,
        cashoutError: null,
      };
    case 'round_open':
      return {
        ...view,
        maintenance: false,
        round: message.round,
        myBet: null,
        history: message.history,
        bets: { count: 0, total: 0 },
        betError: null,
        cashoutError: null,
      };
    case 'bets':
      return { ...view, bets: { count: message.count, total: message.total } };
    case 'round_start':
      return view.round?.id === message.id
        ? { ...view, round: { ...view.round, phase: 'RUNNING', startedAt: message.startedAt } }
        : view;
    case 'bet_accepted':
      return { ...view, myBet: message.bet, betError: null };
    case 'bet_rejected':
      return { ...view, betError: message.code };
    case 'cashed_out':
      return view.myBet?.id === message.betId
        ? {
            ...view,
            myBet: {
              ...view.myBet,
              status: 'WON',
              cashedM100: message.m100,
              payout: message.payout,
            },
            cashoutError: null,
            walletTick: view.walletTick + 1,
          }
        : view;
    case 'cashout_rejected':
      return { ...view, cashoutError: message.code };
    case 'round_end': {
      const item: HistoryItem | null =
        message.round.resultM100 === null
          ? null
          : {
              id: message.round.id,
              nonce: message.round.nonce,
              resultM100: message.round.resultM100,
            };
      const history =
        item === null || view.history.some((h) => h.id === item.id)
          ? view.history
          : [item, ...view.history].slice(0, HISTORY_SIZE);
      const settled = message.you ?? view.myBet;
      return {
        ...view,
        round: message.round,
        myBet: settled,
        history,
        walletTick: settled === null ? view.walletTick : view.walletTick + 1,
      };
    }
    case 'error':
      return message.code === 'game_unavailable' ? { ...view, maintenance: true } : view;
    case 'pong':
      return view;
  }
}

export function withConnection(view: RoomView, connection: Connection): RoomView {
  return view.connection === connection ? view : { ...view, connection };
}

/** Écran à afficher (doc 11 § 2 sexies). */
export type Screen =
  | 'connecting'
  | 'failed'
  | 'maintenance'
  | 'waiting'
  | 'betting'
  | 'placed'
  | 'flying'
  | 'cashed'
  | 'crashed';

export function screenOf(view: RoomView): Screen {
  if (view.connection === 'connecting' && view.round === null) return 'connecting';
  if (view.connection === 'failed' || view.connection === 'replaced') return 'failed';
  const round = view.round;
  if (round === null) return view.maintenance ? 'maintenance' : 'waiting';
  const bet = view.myBet;
  if (round.phase === 'BETTING') return bet === null ? 'betting' : 'placed';
  if (round.phase === 'RUNNING') return bet?.status === 'WON' ? 'cashed' : 'flying';
  // ENDED
  return bet?.status === 'WON' ? 'cashed' : 'crashed';
}
