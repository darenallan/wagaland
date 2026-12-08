import * as v from 'valibot';
import { ServerMessage, type ClientMessage } from '@vinbet/shared/games/crash';
import type { Connection } from './state.ts';

/**
 * Connexion WebSocket du jeu crash (doc 11 § 2 sexies) : reconnexion 1, 2, 4, 8 puis 15 s, mesure du décalage
 * d'horloge avec le serveur (`hello`, `pong`). Aucune dépendance au navigateur : les sockets et les
 * minuteries sont injectés (tests).
 */

export const BACKOFF_MS: readonly number[] = [1_000, 2_000, 4_000, 8_000, 15_000];
export const PING_EVERY_MS = 15_000;
/** Premiers essais sans jamais s'être connecté : au-delà, on affiche l'échec et « Réessayer ». */
export const MAX_FIRST_ATTEMPTS = 3;

export interface SocketLike {
  onopen: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: { code: number }) => void) | null;
  onerror: (() => void) | null;
  send(data: string): void;
  close(code?: number): void;
}

export interface ConnectionDeps {
  readonly url: string;
  createSocket(url: string): SocketLike;
  setTimer(fn: () => void, ms: number): unknown;
  clearTimer(handle: unknown): void;
  now(): number;
  onMessage(message: ServerMessage): void;
  onStatus(status: Connection): void;
}

/** Codes de fermeture après lesquels on ne se reconnecte PAS. */
const CLOSE_REPLACED = 4000;
const CLOSE_POLICY = 1008;
const CLOSE_SESSION = 4001;

export class RoomConnection {
  private socket: SocketLike | null = null;
  private attempt = 0;
  private everOnline = false;
  private stopped = true;
  private retryTimer: unknown = null;
  private pingTimer: unknown = null;
  private pingSeq = 0;
  private bestRtt = Infinity;
  /** `heure du serveur − heure locale`, en ms (mesurée au meilleur aller-retour). */
  offsetMs = 0;
  private readonly sentAt = new Map<number, number>();

  constructor(private readonly deps: ConnectionDeps) {}

  start(): void {
    this.stopped = false;
    this.attempt = 0;
    this.everOnline = false;
    this.open();
  }

  stop(): void {
    this.stopped = true;
    this.clearTimers();
    const socket = this.socket;
    this.socket = null;
    if (socket) {
      socket.onclose = null;
      socket.onmessage = null;
      socket.onerror = null;
      socket.close(1000);
    }
  }

  /** Heure du serveur estimée, en ms depuis l'époque. */
  serverNow(): number {
    return this.deps.now() + this.offsetMs;
  }

  /** `false` si la socket n'est pas ouverte (rien n'est envoyé). */
  send(message: ClientMessage): boolean {
    if (!this.socket || !this.isOnline) return false;
    this.socket.send(JSON.stringify(message));
    return true;
  }

  private isOnline = false;

  private open(): void {
    this.isOnline = false;
    this.deps.onStatus(this.everOnline ? 'reconnecting' : 'connecting');
    let socket: SocketLike;
    try {
      socket = this.deps.createSocket(this.deps.url);
    } catch {
      this.scheduleRetry();
      return;
    }
    this.socket = socket;
    socket.onmessage = (event) => {
      if (typeof event.data !== 'string') return;
      let json: unknown;
      try {
        json = JSON.parse(event.data);
      } catch {
        return;
      }
      const parsed = v.safeParse(ServerMessage, json);
      if (!parsed.success) return;
      const message = parsed.output;
      if (message.t === 'hello') {
        this.isOnline = true;
        this.everOnline = true;
        this.attempt = 0;
        this.syncClock(message.serverTime, this.deps.now(), this.deps.now());
        this.deps.onStatus('online');
        this.startPing();
      } else if (message.t === 'pong') {
        const sent = this.sentAt.get(message.n);
        this.sentAt.delete(message.n);
        if (sent !== undefined) this.syncClock(message.serverTime, sent, this.deps.now());
      }
      this.deps.onMessage(message);
    };
    socket.onclose = (event) => {
      this.socket = null;
      this.isOnline = false;
      this.clearTimers();
      if (this.stopped) return;
      if (event.code === CLOSE_REPLACED) {
        this.deps.onStatus('replaced');
        return;
      }
      if (event.code === CLOSE_POLICY || event.code === CLOSE_SESSION) {
        this.deps.onStatus('failed');
        return;
      }
      this.scheduleRetry();
    };
    socket.onerror = () => undefined; // `onclose` suit toujours
  }

  private scheduleRetry(): void {
    if (this.stopped) return;
    if (!this.everOnline && this.attempt >= MAX_FIRST_ATTEMPTS) {
      this.deps.onStatus('failed');
      return;
    }
    const delay = BACKOFF_MS[Math.min(this.attempt, BACKOFF_MS.length - 1)] ?? 15_000;
    this.attempt += 1;
    this.deps.onStatus(this.everOnline ? 'reconnecting' : 'connecting');
    this.retryTimer = this.deps.setTimer(() => {
      this.retryTimer = null;
      this.open();
    }, delay);
  }

  /** Décalage d'horloge : point milieu de l'aller-retour, gardé pour le MEILLEUR aller-retour mesuré. */
  private syncClock(serverTimeIso: string, sentAt: number, receivedAt: number): void {
    const server = Date.parse(serverTimeIso);
    if (Number.isNaN(server)) return;
    const rtt = Math.max(0, receivedAt - sentAt);
    if (rtt <= this.bestRtt) {
      this.bestRtt = rtt;
      this.offsetMs = server - (sentAt + rtt / 2);
    }
  }

  private startPing(): void {
    const tick = (): void => {
      this.pingTimer = null;
      if (this.stopped || !this.isOnline) return;
      this.pingSeq += 1;
      this.sentAt.set(this.pingSeq, this.deps.now());
      this.send({ v: 1, t: 'ping', n: this.pingSeq });
      this.pingTimer = this.deps.setTimer(tick, PING_EVERY_MS);
    };
    this.clearPing();
    this.pingTimer = this.deps.setTimer(tick, 1_000);
  }

  private clearPing(): void {
    if (this.pingTimer !== null) this.deps.clearTimer(this.pingTimer);
    this.pingTimer = null;
  }

  private clearTimers(): void {
    this.clearPing();
    if (this.retryTimer !== null) this.deps.clearTimer(this.retryTimer);
    this.retryTimer = null;
  }
}
