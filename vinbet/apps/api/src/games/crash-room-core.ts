import {
  commitmentOf,
  crashRound,
  decideBet,
  effectiveTargetM100,
  m100AtMs,
  MIN_M100,
  payoutFor,
  runMsFor,
  type BetView,
  type ClientMessage,
  type CrashBetRules,
  type CrashConfig,
  type GameErrorCode,
  type HistoryItem,
  type RoundView,
  type ServerMessage,
} from '@vinbet/shared/games/crash';
import type { Sql } from '../lib/db.ts';
import type { Logger } from '../lib/logger.ts';
import { placeBet } from './place-bet.ts';
import {
  cancelRound,
  endRound,
  getGameBySlug,
  getRound,
  openRound,
  recentEndedRounds,
  startRound,
} from './rounds.ts';
import { settleBet, type SettleDecision } from './settle.ts';

/**
 * Cœur de la salle d'Envol (doc 10/envol § 7), SANS dépendance à Cloudflare : l'horloge, le stockage, les
 * alarmes, les sockets et la base sont injectés. Le Durable Object (`crash-room.ts`) n'est qu'une enveloppe ;
 * les tests pilotent ce cœur avec une horloge simulée.
 *
 * Principes (doc 09 § 8) : tout l'état est dans le stockage (jamais « en mémoire seulement ») ; la phase se
 * recalcule depuis les horodatages stockés ; la base arbitre les placements (`FOR SHARE` contre `UPDATE RUNNING`) ;
 * un encaissement n'est confirmé qu'APRÈS son écriture en base ; la graine ne quitte le stockage qu'à `ENDED`.
 */

export interface RoomUser {
  readonly userId: string;
  readonly sessionId: string;
}

export interface RoomStorage {
  get<T>(key: string): Promise<T | undefined>;
  put(key: string, value: unknown): Promise<void>;
  /** Supprime toutes les clés d'un préfixe. */
  deletePrefix(prefix: string): Promise<void>;
  /** Toutes les valeurs d'un préfixe. */
  listPrefix<T>(prefix: string): Promise<T[]>;
}

export interface RoomTransport {
  connectedUserIds(): string[];
  sendToUser(userId: string, message: ServerMessage): void;
  broadcast(message: ServerMessage): void;
  closeUser(userId: string, code: number, reason: string): void;
}

export interface RoomDeps {
  now(): number;
  /** Programme l'unique alarme (remplace la précédente). */
  setAlarm(atMs: number): Promise<void>;
  storage: RoomStorage;
  withSql<T>(fn: (sql: Sql) => Promise<T>): Promise<T>;
  transport: RoomTransport;
  log: Logger;
  newSeed(): string;
  newId(): string;
  /** Exécute `fn` dans `ms` ms (regroupement du message `bets`) ; sans effet sur la logique de jeu. */
  later(ms: number, fn: () => void): void;
}

type Phase = 'IDLE' | 'BETTING' | 'RUNNING' | 'ENDED';

interface RoundState {
  id: string;
  nonce: number;
  commitment: string;
  serverSeed: string;
  resultM100: number;
  runMs: number;
  config: CrashConfig;
  bettingEndsAtMs: number;
  startedAtMs: number | null;
  endedAtMs: number | null;
}

interface RoomState {
  v: 1;
  slug: string | null;
  phase: Phase;
  round: RoundState | null;
  config: CrashConfig | null;
  history: HistoryItem[] | null;
  /** Prochain essai (écriture en base à refaire, ouverture ratée), en ms. */
  retryAtMs: number | null;
}

interface BetState {
  id: string;
  userId: string;
  stake: number;
  auto: number | null;
  status: 'PLACED' | 'WON' | 'LOST' | 'REFUNDED';
  /** Décision à écrire en base (rejouée à l'identique tant qu'elle n'est pas appliquée). */
  decision: SettleDecision | null;
  cashedM100: number | null;
  payout: number | null;
}

const STATE_KEY = 'state';
const BET_PREFIX = 'bet:';
const RETRY_MS = 5_000;
const OPEN_RETRY_MS = 2_000;
const SETTLE_BATCH = 50;
/** Au-delà, le cron de rattrapage prend le relais (doc 09 § 8). */
const SETTLE_GIVE_UP_MS = 60_000;
const HISTORY_SIZE = 20;
const BETS_BROADCAST_MS = 1_000;
const LARGE_WIN = 1_000_000;

const iso = (ms: number): string => new Date(ms).toISOString();

export class CrashRoomCore {
  private state: RoomState = {
    v: 1,
    slug: null,
    phase: 'IDLE',
    round: null,
    config: null,
    history: null,
    retryAtMs: null,
  };
  private readonly bets = new Map<string, BetState>();
  private readonly inflight = new Set<string>();
  private chain: Promise<void> = Promise.resolve();
  private betsBroadcastAt = 0;
  private betsBroadcastQueued = false;

  constructor(private readonly deps: RoomDeps) {}

  // --- Chargement -------------------------------------------------------------------------------------------

  /** À appeler avant tout événement (constructeur du Durable Object, `blockConcurrencyWhile`). */
  async load(): Promise<void> {
    const saved = await this.deps.storage.get<RoomState>(STATE_KEY);
    if (saved?.v === 1) this.state = saved;
    this.bets.clear();
    for (const bet of await this.deps.storage.listPrefix<BetState>(BET_PREFIX)) {
      this.bets.set(bet.id, bet);
    }
  }

  /** Une manche entamée avant une coupure doit avoir son alarme (réveil explicite). */
  get needsAlarm(): boolean {
    return this.state.phase !== 'IDLE';
  }

  /** Copie de l'état interne (graine comprise) : RÉSERVÉE aux tests, jamais exposée par le Durable Object. */
  inspect(): {
    phase: Phase;
    round: RoundState | null;
    bets: BetState[];
    retryAtMs: number | null;
  } {
    return {
      phase: this.state.phase,
      round: this.state.round ? { ...this.state.round } : null,
      bets: [...this.bets.values()].map((b) => ({ ...b })),
      retryAtMs: this.state.retryAtMs,
    };
  }

  private async persist(): Promise<void> {
    await this.deps.storage.put(STATE_KEY, this.state);
  }

  private async persistBet(bet: BetState): Promise<void> {
    await this.deps.storage.put(`${BET_PREFIX}${bet.id}`, bet);
  }

  /** Identifie la salle (slug validé par le Worker) ; sans effet si déjà connu. */
  async bindSlug(slug: string): Promise<void> {
    if (this.state.slug === slug) return;
    this.state.slug = slug;
    await this.persist();
  }

  // --- Machine d'états --------------------------------------------------------------------------------------

  /** Avance la machine autant que l'horloge le permet, puis programme la prochaine alarme. Sérialisé. */
  tick(): Promise<void> {
    const run = this.chain.then(() => this.runTick());
    this.chain = run.catch(() => undefined);
    return run;
  }

  private async runTick(): Promise<void> {
    for (let i = 0; i < 6; i += 1) {
      let progressed = false;
      try {
        progressed = await this.step();
      } catch (err) {
        this.deps.log.error('round.step_failed', { err, phase: this.state.phase });
        this.state.retryAtMs = this.deps.now() + OPEN_RETRY_MS;
      }
      if (!progressed) break;
    }
    await this.persist();
    await this.scheduleNext();
  }

  private hasPendingDecision(): boolean {
    for (const bet of this.bets.values()) {
      if (bet.status === 'PLACED' && bet.decision !== null) return true;
    }
    return false;
  }

  private async step(): Promise<boolean> {
    const now = this.deps.now();
    const { phase, round } = this.state;

    if (this.state.retryAtMs !== null && now >= this.state.retryAtMs) {
      this.state.retryAtMs = null;
      await this.settlePending();
    }

    if (phase === 'IDLE') return this.deps.transport.connectedUserIds().length > 0 && this.open();
    if (!round) return false;

    if (phase === 'BETTING') return now >= round.bettingEndsAtMs ? this.start(round) : false;
    if (phase === 'RUNNING') {
      return round.startedAtMs !== null && now >= round.startedAtMs + round.runMs
        ? this.finish(round)
        : false;
    }
    // ENDED : après `endedMs`, nouvelle manche s'il y a des joueurs ; sinon la salle dort jusqu'à un réveil.
    if (round.endedAtMs !== null && now >= round.endedAtMs + round.config.endedMs) {
      return this.deps.transport.connectedUserIds().length > 0 ? this.open() : false;
    }
    return false;
  }

  private async scheduleNext(): Promise<void> {
    const { phase, round, retryAtMs } = this.state;
    const now = this.deps.now();
    let deadline: number | null = null;
    if (round) {
      if (phase === 'BETTING') deadline = round.bettingEndsAtMs;
      else if (phase === 'RUNNING' && round.startedAtMs !== null)
        deadline = round.startedAtMs + round.runMs;
      else if (phase === 'ENDED' && round.endedAtMs !== null)
        deadline = round.endedAtMs + round.config.endedMs;
    }
    let next: number | null = null;
    if (deadline !== null) {
      if (deadline > now) next = deadline;
      // Échéance dépassée sans progrès : erreur en cours (essai programmé) ; la salle ENDED sans joueur dort.
      else if (retryAtMs === null && phase !== 'ENDED') next = now + OPEN_RETRY_MS;
    }
    if (retryAtMs !== null)
      next =
        next === null || deadline === null || deadline <= now
          ? retryAtMs
          : Math.min(next, retryAtMs);
    if (next === null) return;
    await this.deps.setAlarm(Math.max(next, now + 1));
  }

  // --- Ouverture --------------------------------------------------------------------------------------------

  private async open(): Promise<boolean> {
    const slug = this.state.slug;
    if (slug === null) return false;
    const seed = this.deps.newSeed();
    const commitment = await commitmentOf(seed);

    const opened = await this.deps.withSql(async (sql) => {
      const game = await getGameBySlug(sql, slug);
      if (game?.engineType !== 'crash' || game.status !== 'live' || game.config === null) {
        return null;
      }
      await this.cancelOrphans(sql, game.id);
      const round = await openRound(sql, { gameId: game.id, commitment, config: game.config });
      const history = await recentEndedRounds(sql, game.id, HISTORY_SIZE);
      return { round, history };
    });

    if (opened === null) {
      // Jeu en maintenance ou masqué : plus aucune nouvelle manche (la précédente s'est terminée normalement).
      this.state.phase = 'IDLE';
      this.state.round = null;
      await this.clearBets();
      await this.persist();
      this.deps.transport.broadcast({ v: 1, t: 'error', code: 'game_unavailable' });
      return false;
    }

    const { round, history } = opened;
    const { m100 } = await crashRound(seed, round.nonce, round.config.rtpBp, round.config.capM100);
    await this.clearBets();
    this.state.phase = 'BETTING';
    this.state.config = round.config;
    this.state.history = history;
    this.state.round = {
      id: round.id,
      nonce: round.nonce,
      commitment,
      serverSeed: seed,
      resultM100: m100,
      runMs: runMsFor(m100, round.config.rateMicro),
      config: round.config,
      // Toute la chronologie suit l'horloge de la salle (une seule horloge) ; la base arbitre seulement les placements.
      bettingEndsAtMs: this.deps.now() + round.config.bettingMs,
      startedAtMs: null,
      endedAtMs: null,
    };
    await this.persist();
    const view = this.roundView();
    if (view === null) return false;
    this.deps.transport.broadcast({ v: 1, t: 'round_open', round: view, history });
    return true;
  }

  /** Une manche ouverte en base mais inconnue de la salle (état perdu) n'a plus sa graine : annulée et remboursée. */
  private async cancelOrphans(sql: Sql, gameId: string): Promise<void> {
    const orphans = await sql<{ id: string }[]>`
      SELECT id FROM game_rounds WHERE game_id = ${gameId} AND status IN ('BETTING', 'RUNNING')`;
    for (const { id } of orphans) {
      await cancelRound(sql, id);
      this.deps.log.warn('round.stalled', { roundId: id, reason: 'orphan' });
    }
    await refundCancelledBets(sql, this.deps.log);
  }

  private async clearBets(): Promise<void> {
    this.bets.clear();
    this.inflight.clear();
    await this.deps.storage.deletePrefix(BET_PREFIX);
  }

  // --- Départ -----------------------------------------------------------------------------------------------

  private async start(round: RoundState): Promise<boolean> {
    const started = await this.deps.withSql((sql) => startRound(sql, round.id));
    if (started === null) {
      const current = await this.deps.withSql((sql) => getRound(sql, round.id));
      if (current?.status !== 'RUNNING') {
        // Manche annulée en base (cron) : on repart sur une nouvelle.
        this.deps.log.warn('round.stalled', {
          roundId: round.id,
          reason: 'cancelled_before_start',
        });
        this.state.phase = 'IDLE';
        this.state.round = null;
        await this.persist();
        return this.deps.transport.connectedUserIds().length > 0;
      }
    }
    // Départ annoncé aux joueurs = instant où la base a validé le passage à RUNNING (horloge de la salle).
    round.startedAtMs = this.deps.now();
    this.state.phase = 'RUNNING';
    await this.persist();
    this.deps.transport.broadcast({
      v: 1,
      t: 'round_start',
      id: round.id,
      startedAt: iso(round.startedAtMs),
      rateMicro: round.config.rateMicro,
    });
    return true;
  }

  // --- Fin --------------------------------------------------------------------------------------------------

  private rulesOf(bet: BetState, config: CrashConfig): CrashBetRules {
    return {
      stake: bet.stake,
      autoCashoutM100: bet.auto,
      maxPayout: config.maxPayout,
      capM100: config.capM100,
    };
  }

  private async finish(round: RoundState): Promise<boolean> {
    // La base est la vérité sur les paris : on y rattrape un placement validé mais jamais noté par la salle
    // (coupure entre le COMMIT et l'écriture du stockage).
    const dbBets = await this.deps.withSql((sql) => loadRoundBets(sql, round.id));
    for (const row of dbBets) {
      if (!this.bets.has(row.id)) {
        const added: BetState = { ...row, decision: null };
        this.bets.set(row.id, added);
        await this.persistBet(added);
      }
    }

    for (const bet of this.bets.values()) {
      if (bet.status !== 'PLACED' || bet.decision !== null) continue;
      const d = decideBet(this.rulesOf(bet, round.config), round.resultM100, null);
      bet.decision =
        d.status === 'WON' ? { kind: 'WON', m100: d.m100, payout: d.payout } : { kind: 'LOST' };
      await this.persistBet(bet);
    }

    const endedAt = await this.deps.withSql(async (sql) => {
      const at = await endRound(sql, {
        roundId: round.id,
        serverSeed: round.serverSeed,
        resultM100: round.resultM100,
      });
      if (at !== null) return at;
      // Réponse perdue d'un essai précédent, ou manche annulée par le cron : la base tranche.
      const current = await getRound(sql, round.id);
      return current?.status === 'ENDED' ? current.endedAt : null;
    });
    if (endedAt === null) {
      this.deps.log.warn('round.stalled', { roundId: round.id, reason: 'cancelled_before_end' });
      this.state.phase = 'IDLE';
      this.state.round = null;
      await this.clearBets();
      await this.persist();
      return this.deps.transport.connectedUserIds().length > 0;
    }

    round.endedAtMs = this.deps.now();
    this.state.phase = 'ENDED';
    const item = { id: round.id, nonce: round.nonce, resultM100: round.resultM100 };
    this.state.history = [item, ...(this.state.history ?? [])].slice(0, HISTORY_SIZE);
    await this.persist();

    await this.settlePending();
    this.logExposure(round);
    this.broadcastRoundEnd();
    return true;
  }

  private logExposure(round: RoundState): void {
    let staked = 0;
    let paid = 0;
    let count = 0;
    for (const bet of this.bets.values()) {
      count += 1;
      staked += bet.stake;
      if (bet.decision?.kind === 'WON') paid += bet.decision.payout;
    }
    this.deps.log.info('round.exposure', {
      roundId: round.id,
      nonce: round.nonce,
      resultM100: round.resultM100,
      bets: count,
      staked,
      paid,
    });
  }

  private broadcastRoundEnd(): void {
    const view = this.roundView();
    if (view === null) return;
    const users = new Set(this.deps.transport.connectedUserIds());
    const byUser = new Map<string, BetState>();
    for (const bet of this.bets.values()) byUser.set(bet.userId, bet);
    for (const userId of users) {
      const bet = byUser.get(userId);
      this.deps.transport.sendToUser(userId, {
        v: 1,
        t: 'round_end',
        round: view,
        you: bet ? this.betView(bet) : null,
      });
    }
  }

  // --- Règlement --------------------------------------------------------------------------------------------

  /** Écrit en base les décisions en attente, par lots ; ce qui échoue est rejoué (alarme) puis laissé au cron. */
  private async settlePending(): Promise<void> {
    const pending = [...this.bets.values()].filter(
      (b) => b.status === 'PLACED' && b.decision !== null && !this.inflight.has(b.id),
    );
    if (pending.length === 0) return;
    for (let i = 0; i < pending.length; i += SETTLE_BATCH) {
      const batch = pending.slice(i, i + SETTLE_BATCH);
      for (const b of batch) this.inflight.add(b.id);
      try {
        await this.deps.withSql(async (sql) => {
          await Promise.all(batch.map((b) => this.applyDecision(sql, b)));
        });
      } catch (err) {
        this.deps.log.error('bet.settle_failed', { err });
      } finally {
        for (const b of batch) this.inflight.delete(b.id);
      }
    }
    const round = this.state.round;
    const stillPending = this.hasPendingDecision();
    const deadline = round?.endedAtMs != null ? round.endedAtMs + SETTLE_GIVE_UP_MS : Infinity;
    if (stillPending && this.deps.now() < deadline) {
      this.state.retryAtMs = this.deps.now() + RETRY_MS;
    }
  }

  /** Applique la décision d'un pari ; renvoie `true` si le pari est réglé. N'élève jamais d'erreur. */
  private async applyDecision(sql: Sql, bet: BetState): Promise<boolean> {
    const decision = bet.decision;
    if (decision === null) return false;
    try {
      const out = await settleBet(sql, bet.id, decision);
      if (out.applied) {
        bet.status = out.status;
        if (decision.kind === 'WON') {
          bet.cashedM100 = decision.m100;
          bet.payout = decision.payout;
          if (decision.payout >= LARGE_WIN) {
            this.deps.log.warn('bet.large_win', { betId: bet.id, payout: decision.payout });
          }
          if (this.state.phase === 'RUNNING') {
            // Encaissement manuel enfin écrit après une panne : confirmé SEULEMENT maintenant.
            this.deps.transport.sendToUser(bet.userId, {
              v: 1,
              t: 'cashed_out',
              betId: bet.id,
              m100: decision.m100,
              payout: decision.payout,
            });
          }
        }
      } else {
        // Déjà réglé ailleurs (cron, essai précédent dont la réponse s'est perdue) : on s'aligne sur la base.
        const rows = await sql<
          { status: BetState['status']; cashed_m100: number | null; payout: number | null }[]
        >`SELECT status, cashed_m100, payout FROM bets WHERE id = ${bet.id}`;
        const row = rows[0];
        if (!row || row.status === 'PLACED') return false;
        bet.status = row.status;
        bet.cashedM100 = row.cashed_m100;
        bet.payout = row.payout;
      }
      await this.persistBet(bet);
      return true;
    } catch (err) {
      this.deps.log.error('bet.settle_failed', { err, betId: bet.id });
      this.state.retryAtMs = this.deps.now() + RETRY_MS;
      return false;
    }
  }

  // --- Connexion --------------------------------------------------------------------------------------------

  /** Message d'accueil d'une socket ; réveille la salle (ouverture d'une manche si besoin). */
  async hello(user: RoomUser): Promise<ServerMessage | null> {
    await this.tick();
    if (this.state.config === null || this.state.history === null) {
      const slug = this.state.slug;
      if (slug === null) return null;
      const loaded = await this.deps.withSql(async (sql) => {
        const game = await getGameBySlug(sql, slug);
        const config = game?.config ?? null;
        if (game === null || config === null) return null;
        return {
          config,
          history: await recentEndedRounds(sql, game.id, HISTORY_SIZE),
        };
      });
      if (loaded === null) return null;
      this.state.config ??= loaded.config;
      this.state.history ??= loaded.history;
      await this.persist();
    }
    const config = this.state.round?.config ?? this.state.config;
    const mine = this.betOf(user.userId);
    let total = 0;
    for (const b of this.bets.values()) total += b.stake;
    return {
      v: 1,
      t: 'hello',
      serverTime: iso(this.deps.now()),
      limits: {
        minBet: config.minBet,
        maxBet: config.maxBet,
        maxPayout: config.maxPayout,
        capM100: config.capM100,
        minAutoCashoutM100: config.minAutoCashoutM100,
        rtpBp: config.rtpBp,
      },
      rateMicro: config.rateMicro,
      round: this.roundView(),
      myBet: mine ? this.betView(mine) : null,
      history: this.state.history,
      bets: { count: this.bets.size, total },
    };
  }

  // --- Messages des joueurs ---------------------------------------------------------------------------------

  async onMessage(user: RoomUser, message: ClientMessage): Promise<ServerMessage | null> {
    switch (message.t) {
      case 'ping':
        return { v: 1, t: 'pong', n: message.n, serverTime: iso(this.deps.now()) };
      case 'place_bet':
        await this.onPlaceBet(user, message);
        return null;
      case 'cash_out':
        await this.onCashOut(user, message.betId);
        return null;
    }
  }

  private reject(user: RoomUser, clientRef: string, code: GameErrorCode): void {
    this.deps.transport.sendToUser(user.userId, { v: 1, t: 'bet_rejected', clientRef, code });
  }

  private async onPlaceBet(
    user: RoomUser,
    msg: Extract<ClientMessage, { t: 'place_bet' }>,
  ): Promise<void> {
    const round = this.state.round;
    if (this.state.phase !== 'BETTING' || !round || this.deps.now() >= round.bettingEndsAtMs) {
      this.reject(user, msg.clientRef, 'round_closed');
      return;
    }
    let result;
    try {
      result = await this.deps.withSql((sql) =>
        placeBet(sql, {
          userId: user.userId,
          sessionId: user.sessionId,
          roundId: round.id,
          clientRef: msg.clientRef,
          stake: msg.stake,
          autoCashoutM100: msg.autoCashoutM100 ?? null,
          betId: this.deps.newId(),
        }),
      );
    } catch (err) {
      this.deps.log.error('bet.place_failed', { err });
      this.reject(user, msg.clientRef, 'internal_error');
      return;
    }
    if (!result.ok) {
      if (result.code === 'session_invalid') {
        this.deps.transport.closeUser(user.userId, 4001, 'session');
        return;
      }
      this.reject(user, msg.clientRef, result.code);
      return;
    }
    const { bet } = result;
    if (bet.roundId !== round.id) {
      // `clientRef` d'une manche passée : jamais présenté comme un pari de cette manche.
      this.reject(user, msg.clientRef, 'validation_failed');
      return;
    }
    let state = this.bets.get(bet.id);
    if (!state) {
      state = {
        id: bet.id,
        userId: bet.userId,
        stake: bet.stake,
        auto: bet.autoCashoutM100,
        status: bet.status,
        decision: null,
        cashedM100: bet.cashedM100,
        payout: bet.payout,
      };
      this.bets.set(bet.id, state);
      await this.persistBet(state);
    }
    this.deps.transport.sendToUser(user.userId, {
      v: 1,
      t: 'bet_accepted',
      clientRef: msg.clientRef,
      bet: this.betView(state),
    });
    this.queueBetsBroadcast();
  }

  private async onCashOut(user: RoomUser, betId: string): Promise<void> {
    const reply = (code: GameErrorCode): void =>
      this.deps.transport.sendToUser(user.userId, { v: 1, t: 'cashout_rejected', betId, code });
    const bet = this.bets.get(betId);
    const round = this.state.round;
    if (bet?.userId !== user.userId || !round) {
      reply('validation_failed');
      return;
    }
    if (bet.status === 'WON' && bet.cashedM100 !== null && bet.payout !== null) {
      // Double clic : même réponse, aucun second règlement.
      this.deps.transport.sendToUser(user.userId, {
        v: 1,
        t: 'cashed_out',
        betId,
        m100: bet.cashedM100,
        payout: bet.payout,
      });
      return;
    }
    if (bet.status !== 'PLACED') {
      reply('too_late');
      return;
    }
    if (this.state.phase === 'BETTING') {
      reply('round_closed');
      return;
    }
    if (this.state.phase !== 'RUNNING' || round.startedAtMs === null) {
      reply('too_late');
      return;
    }
    if (this.inflight.has(betId) || bet.decision !== null) return; // déjà en cours d'écriture

    // L'instant est celui de la RÉCEPTION par le serveur (horloge de la salle), jamais celui du client.
    const t = this.deps.now() - round.startedAtMs;
    const current = m100AtMs(t, round.config.rateMicro);
    if (t > round.runMs || current > round.resultM100 || round.resultM100 <= MIN_M100) {
      reply('too_late');
      return;
    }
    // Sous ×1,01 il n'y a rien à encaisser (sinon la mise serait toujours rendue : RTP de 100 %).
    if (current <= MIN_M100) {
      reply('validation_failed');
      return;
    }
    // Un plafond de paiement ou un encaissement automatique plus bas a déjà « sonné » : payé à ce niveau.
    const m100 = Math.min(current, effectiveTargetM100(this.rulesOf(bet, round.config)));
    const payout = payoutFor(bet.stake, m100, round.config.maxPayout);
    bet.decision = { kind: 'WON', m100, payout };
    await this.persistBet(bet);

    this.inflight.add(betId);
    let done = false;
    try {
      done = await this.deps.withSql((sql) => this.applyDecision(sql, bet));
    } catch (err) {
      this.deps.log.error('bet.settle_failed', { err, betId });
    } finally {
      this.inflight.delete(betId);
    }
    // `cashed_out` est envoyé par `applyDecision`, APRÈS l'écriture en base (jamais avant).
    if (done && statusOf(bet) === 'WON') return;
    if (done) {
      reply('too_late'); // réglé autrement entre-temps (manche annulée, cron)
      return;
    }
    // Écriture impossible : RIEN n'est confirmé au joueur ; même décision rejouée par l'alarme.
    this.state.retryAtMs = this.deps.now() + RETRY_MS;
    await this.persist();
    await this.scheduleNext();
  }

  // --- Vues -------------------------------------------------------------------------------------------------

  private betOf(userId: string): BetState | undefined {
    for (const bet of this.bets.values()) if (bet.userId === userId) return bet;
    return undefined;
  }

  private betView(bet: BetState): BetView {
    // Tant que le règlement n'est pas écrit, la décision connue de la salle est présentée comme issue.
    const d = bet.status === 'PLACED' ? bet.decision : null;
    const roundEnded = this.state.phase === 'ENDED';
    if (roundEnded && d !== null && bet.status === 'PLACED') {
      return {
        id: bet.id,
        stake: bet.stake,
        autoCashoutM100: bet.auto,
        status: d.kind === 'WON' ? 'WON' : d.kind === 'LOST' ? 'LOST' : 'REFUNDED',
        cashedM100: d.kind === 'WON' ? d.m100 : null,
        payout: d.kind === 'WON' ? d.payout : null,
      };
    }
    return {
      id: bet.id,
      stake: bet.stake,
      autoCashoutM100: bet.auto,
      status: bet.status,
      cashedM100: bet.cashedM100,
      payout: bet.payout,
    };
  }

  /** Vue publique de la manche : graine et résultat seulement APRÈS `ENDED`. */
  private roundView(): RoundView | null {
    const { phase, round } = this.state;
    if (!round || phase === 'IDLE') return null;
    const ended = phase === 'ENDED';
    return {
      id: round.id,
      nonce: round.nonce,
      phase,
      commitment: round.commitment,
      bettingEndsAt: iso(round.bettingEndsAtMs),
      startedAt: round.startedAtMs === null ? null : iso(round.startedAtMs),
      endedAt: round.endedAtMs === null ? null : iso(round.endedAtMs),
      resultM100: ended ? round.resultM100 : null,
      serverSeed: ended ? round.serverSeed : null,
    };
  }

  private queueBetsBroadcast(): void {
    const send = (): void => {
      this.betsBroadcastQueued = false;
      this.betsBroadcastAt = this.deps.now();
      let total = 0;
      for (const b of this.bets.values()) total += b.stake;
      this.deps.transport.broadcast({ v: 1, t: 'bets', count: this.bets.size, total });
    };
    const wait = this.betsBroadcastAt + BETS_BROADCAST_MS - this.deps.now();
    if (wait <= 0) {
      send();
    } else if (!this.betsBroadcastQueued) {
      this.betsBroadcastQueued = true;
      this.deps.later(wait, send);
    }
  }
}

function statusOf(bet: BetState): BetState['status'] {
  return bet.status;
}

interface RoundBetRow {
  id: string;
  user_id: string;
  stake: number;
  auto_cashout_m100: number | null;
  status: BetState['status'];
  cashed_m100: number | null;
  payout: number | null;
}

/** Paris d'une manche, tels que la base les connaît. */
async function loadRoundBets(sql: Sql, roundId: string): Promise<Omit<BetState, 'decision'>[]> {
  const rows = await sql<RoundBetRow[]>`
    SELECT id, user_id, stake, auto_cashout_m100, status, cashed_m100, payout
      FROM bets WHERE round_id = ${roundId}`;
  return rows.map((r) => ({
    id: r.id,
    userId: r.user_id,
    stake: r.stake,
    auto: r.auto_cashout_m100,
    status: r.status,
    cashedM100: r.cashed_m100,
    payout: r.payout,
  }));
}

/** Rembourse (une fois chacun) les paris encore `PLACED` des manches annulées. Renvoie le nombre de remboursements. */
export async function refundCancelledBets(sql: Sql, log: Logger, limit = 200): Promise<number> {
  const rows = await sql<{ id: string }[]>`
    SELECT b.id FROM bets b JOIN game_rounds r ON r.id = b.round_id
     WHERE r.status = 'CANCELLED' AND b.status = 'PLACED'
     ORDER BY b.created_at LIMIT ${limit}`;
  let refunded = 0;
  for (const { id } of rows) {
    try {
      const out = await settleBet(sql, id, { kind: 'REFUNDED' });
      if (out.applied) refunded += 1;
    } catch (err) {
      log.error('bet.settle_failed', { err, betId: id });
    }
  }
  return refunded;
}
