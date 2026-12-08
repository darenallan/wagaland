import { describe, expect, it } from 'vitest';
import type { ServerMessage } from '@vinbet/shared/games/crash';
import { BACKOFF_MS, MAX_FIRST_ATTEMPTS, RoomConnection, type SocketLike } from './connection.ts';
import type { Connection } from './state.ts';

class FakeSocket implements SocketLike {
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onclose: ((event: { code: number }) => void) | null = null;
  onerror: (() => void) | null = null;
  readonly sent: string[] = [];
  closedWith: number | null = null;
  send(data: string): void {
    this.sent.push(data);
  }
  close(code?: number): void {
    this.closedWith = code ?? 1000;
  }
  emit(message: unknown): void {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
  drop(code = 1006): void {
    this.onclose?.({ code });
  }
}

function setup(nowRef = { t: 1_000_000 }) {
  const sockets: FakeSocket[] = [];
  const timers: { fn: () => void; ms: number; id: number; live: boolean }[] = [];
  const statuses: Connection[] = [];
  const messages: ServerMessage[] = [];
  const conn = new RoomConnection({
    url: 'ws://x/api/games/g/ws',
    createSocket: () => {
      const s = new FakeSocket();
      sockets.push(s);
      return s;
    },
    setTimer: (fn, ms) => {
      const t = { fn, ms, id: timers.length, live: true };
      timers.push(t);
      return t.id;
    },
    clearTimer: (h) => {
      const t = timers[h as number];
      if (t) t.live = false;
    },
    now: () => nowRef.t,
    onMessage: (m) => messages.push(m),
    onStatus: (s) => statuses.push(s),
  });
  const fire = (ms?: number) => {
    const t = timers.find((x) => x.live && (ms === undefined || x.ms === ms));
    if (!t) throw new Error('minuterie absente');
    t.live = false;
    t.fn();
  };
  return { conn, sockets, timers, statuses, messages, fire, nowRef };
}

const hello = (serverTime: string): ServerMessage => ({
  v: 1,
  t: 'hello',
  serverTime,
  limits: {
    minBet: 250,
    maxBet: 500000,
    maxPayout: 5000000,
    capM100: 100000,
    minAutoCashoutM100: 101,
    rtpBp: 9700,
  },
  rateMicro: 70,
  round: null,
  myBet: null,
  history: [],
  bets: { count: 0, total: 0 },
});

describe('RoomConnection', () => {
  it('attente de reconnexion 1, 2, 4, 8 puis 15 s (et 15 s ensuite), remise à zéro après un hello', () => {
    const { conn, sockets, timers, fire, nowRef } = setup();
    conn.start();
    sockets[0]?.emit(hello(new Date(nowRef.t).toISOString()));
    const delays: number[] = [];
    for (let i = 0; i < 7; i += 1) {
      sockets[sockets.length - 1]?.drop();
      const retry = timers.filter((t) => t.live && BACKOFF_MS.includes(t.ms)).at(-1);
      delays.push(retry?.ms ?? -1);
      fire(retry?.ms);
    }
    expect(delays).toEqual([1000, 2000, 4000, 8000, 15000, 15000, 15000]);
    // Reconnecté : le délai repart de 1 s.
    sockets[sockets.length - 1]?.emit(hello(new Date(nowRef.t).toISOString()));
    sockets[sockets.length - 1]?.drop();
    expect(timers.filter((t) => t.live && BACKOFF_MS.includes(t.ms)).at(-1)?.ms).toBe(1000);
  });

  it("jamais connecté : après quelques essais, l'échec est affiché ; connecté une fois : on réessaie toujours", () => {
    const { conn, sockets, statuses, fire, timers } = setup();
    conn.start();
    for (let i = 0; i < MAX_FIRST_ATTEMPTS; i += 1) {
      sockets[sockets.length - 1]?.drop();
      fire(timers.filter((t) => t.live && BACKOFF_MS.includes(t.ms)).at(-1)?.ms);
    }
    sockets[sockets.length - 1]?.drop();
    expect(statuses.at(-1)).toBe('failed');
  });

  it('statuts : connexion → en ligne → reconnexion', () => {
    const { conn, sockets, statuses, nowRef } = setup();
    conn.start();
    expect(statuses).toEqual(['connecting']);
    sockets[0]?.emit(hello(new Date(nowRef.t).toISOString()));
    expect(statuses.at(-1)).toBe('online');
    sockets[0]?.drop();
    expect(statuses.at(-1)).toBe('reconnecting');
  });

  it('codes 4000 (remplacée) et 1008 : pas de reconnexion automatique', () => {
    const a = setup();
    a.conn.start();
    a.sockets[0]?.drop(4000);
    expect(a.statuses.at(-1)).toBe('replaced');
    expect(a.timers.filter((t) => t.live && BACKOFF_MS.includes(t.ms))).toHaveLength(0);
    const b = setup();
    b.conn.start();
    b.sockets[0]?.drop(1008);
    expect(b.statuses.at(-1)).toBe('failed');
  });

  it('messages invalides ou binaires ignorés ; messages valides transmis', () => {
    const { conn, sockets, messages, nowRef } = setup();
    conn.start();
    const s = sockets[0];
    if (!s) throw new Error('socket absente');
    s.onmessage?.({ data: '{pas du json' });
    s.onmessage?.({ data: new ArrayBuffer(4) });
    s.emit({ v: 1, t: 'inconnu' });
    s.emit({ v: 1, t: 'pong', n: 1 }); // champ manquant
    expect(messages).toHaveLength(0);
    s.emit(hello(new Date(nowRef.t).toISOString()));
    expect(messages).toHaveLength(1);
  });

  it('send : refusé hors ligne, JSON sinon', () => {
    const { conn, sockets, nowRef } = setup();
    conn.start();
    expect(conn.send({ v: 1, t: 'ping', n: 1 })).toBe(false);
    sockets[0]?.emit(hello(new Date(nowRef.t).toISOString()));
    expect(conn.send({ v: 1, t: 'ping', n: 2 })).toBe(true);
    expect(JSON.parse(sockets[0]?.sent.at(-1) ?? '{}')).toEqual({ v: 1, t: 'ping', n: 2 });
  });

  it("décalage d'horloge : mesuré au meilleur aller-retour (hello puis pong)", () => {
    const { conn, sockets, nowRef, fire } = setup();
    conn.start();
    // Le serveur a 5 s d'avance sur le client.
    sockets[0]?.emit(hello(new Date(nowRef.t + 5000).toISOString()));
    expect(conn.offsetMs).toBe(5000);
    expect(conn.serverNow()).toBe(nowRef.t + 5000);
    // Un ping : aller-retour de 200 ms, serveur répond à mi-chemin → décalage ≈ 5000 (pire RTT : ignoré si > meilleur).
    fire(1000);
    const sent = JSON.parse(sockets[0]?.sent.at(-1) ?? '{}') as { n: number };
    nowRef.t += 200;
    sockets[0]?.emit({
      v: 1,
      t: 'pong',
      n: sent.n,
      serverTime: new Date(nowRef.t - 100 + 5000).toISOString(),
    });
    expect(conn.offsetMs).toBe(5000);
  });

  it('stop : socket fermée, plus aucune reconnexion', () => {
    const { conn, sockets, timers } = setup();
    conn.start();
    conn.stop();
    expect(sockets[0]?.closedWith).toBe(1000);
    expect(timers.filter((t) => t.live)).toHaveLength(0);
  });
});
