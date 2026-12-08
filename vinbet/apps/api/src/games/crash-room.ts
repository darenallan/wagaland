import { DurableObject } from 'cloudflare:workers';
import {
  ClientMessage,
  MAX_CLIENT_MESSAGES_PER_SECOND,
  MAX_CLIENT_MESSAGE_BYTES,
  newServerSeed,
  type ServerMessage,
} from '@vinbet/shared/games/crash';
import * as v from 'valibot';
import type { Env } from '../env.ts';
import { closeSql, createSql, type Sql } from '../lib/db.ts';
import { createLogger, type Logger } from '../lib/logger.ts';
import {
  CrashRoomCore,
  type RoomDeps,
  type RoomStorage,
  type RoomTransport,
  type RoomUser,
} from './crash-room-core.ts';

/** En-têtes INTERNES posés par le Worker (jamais ceux du client, qui sont ignorés). */
export const HEADER_USER = 'x-vb-user';
export const HEADER_SESSION = 'x-vb-session';
export const HEADER_SLUG = 'x-vb-slug';

const MAX_SOCKETS_PER_USER = 2;
const CLOSE_REPLACED = 4000;
const CLOSE_POLICY = 1008;

interface Attachment extends RoomUser {
  readonly connectedAt: number;
}

/**
 * Durable Object `CrashRoom` : UNE instance par jeu (`<slug>:main`), API Hibernation (le Durable Object dort entre
 * deux messages), transitions de phase par alarmes à partir des horodatages stockés. Toute la logique est dans
 * `CrashRoomCore` ; ici : sockets, limites de débit, stockage et alarmes.
 */
export class CrashRoom extends DurableObject<Env> {
  private readonly core: CrashRoomCore;
  private readonly log: Logger;
  /** Fenêtre de débit par socket (en mémoire : une seconde suffit, la perdre au réveil est sans danger). */
  private readonly windows = new WeakMap<WebSocket, { start: number; count: number }>();

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.log = createLogger(env.LOG_LEVEL, { do: 'crash-room' });
    this.core = new CrashRoomCore(this.deps());
    void ctx.blockConcurrencyWhile(async () => {
      await this.core.load();
      // Réveil après coupure ou redéploiement : la phase se recalcule depuis les horodatages stockés.
      if (this.core.needsAlarm) await ctx.storage.setAlarm(Date.now());
    });
  }

  private deps(): RoomDeps {
    const storage: RoomStorage = {
      get: <T>(key: string) => this.ctx.storage.get<T>(key),
      put: async (key, value) => {
        await this.ctx.storage.put(key, value);
      },
      deletePrefix: async (prefix) => {
        for (;;) {
          const keys = [...(await this.ctx.storage.list({ prefix, limit: 128 })).keys()];
          if (keys.length === 0) return;
          await this.ctx.storage.delete(keys);
        }
      },
      listPrefix: async <T>(prefix: string) => [
        ...(await this.ctx.storage.list<T>({ prefix })).values(),
      ],
    };
    const transport: RoomTransport = {
      connectedUserIds: () => [
        ...new Set(
          this.ctx
            .getWebSockets()
            .map((ws) => (ws.deserializeAttachment() as Attachment | null)?.userId)
            .filter((id): id is string => typeof id === 'string'),
        ),
      ],
      sendToUser: (userId, message) => {
        for (const ws of this.socketsOf(userId)) this.send(ws, message);
      },
      broadcast: (message) => {
        const payload = JSON.stringify(message);
        for (const ws of this.ctx.getWebSockets()) this.trySend(ws, payload);
      },
      closeUser: (userId, code, reason) => {
        for (const ws of this.socketsOf(userId)) this.tryClose(ws, code, reason);
      },
    };
    return {
      now: () => Date.now(),
      setAlarm: (atMs) => this.ctx.storage.setAlarm(atMs),
      storage,
      withSql: async <T>(fn: (sql: Sql) => Promise<T>): Promise<T> => {
        // Une connexion par opération : jamais réutilisée d'un événement à l'autre (contextes d'E/S distincts).
        const sql = createSql(this.env);
        try {
          return await fn(sql);
        } finally {
          await closeSql(sql);
        }
      },
      transport,
      log: this.log,
      newSeed: newServerSeed,
      newId: () => crypto.randomUUID(),
      later: (ms, fn) => {
        setTimeout(fn, ms);
      },
    };
  }

  private socketsOf(userId: string): WebSocket[] {
    return this.ctx
      .getWebSockets()
      .filter((ws) => (ws.deserializeAttachment() as Attachment | null)?.userId === userId);
  }

  private send(ws: WebSocket, message: ServerMessage): void {
    this.trySend(ws, JSON.stringify(message));
  }

  private trySend(ws: WebSocket, payload: string): void {
    try {
      ws.send(payload);
    } catch {
      // Socket déjà fermée : sans conséquence, le pari reste en jeu (doc 10/envol § 8).
    }
  }

  private tryClose(ws: WebSocket, code: number, reason: string): void {
    try {
      ws.close(code, reason);
    } catch {
      // Déjà fermée.
    }
  }

  // --- Entrée : la seule requête HTTP acceptée est l'ouverture d'une WebSocket venant du Worker ------------

  override async fetch(request: Request): Promise<Response> {
    const userId = request.headers.get(HEADER_USER);
    const sessionId = request.headers.get(HEADER_SESSION);
    const slug = request.headers.get(HEADER_SLUG);
    if (
      request.headers.get('Upgrade')?.toLowerCase() !== 'websocket' ||
      userId === null ||
      sessionId === null ||
      slug === null
    ) {
      return new Response('Bad Request', { status: 400 });
    }

    // Au plus 2 sockets par joueur : la plus ancienne est fermée (code 4000).
    const mine = this.socketsOf(userId).sort(
      (a, b) =>
        (a.deserializeAttachment() as Attachment).connectedAt -
        (b.deserializeAttachment() as Attachment).connectedAt,
    );
    while (mine.length >= MAX_SOCKETS_PER_USER) {
      const oldest = mine.shift();
      if (oldest) this.tryClose(oldest, CLOSE_REPLACED, 'replaced');
    }

    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    const attachment: Attachment = { userId, sessionId, connectedAt: Date.now() };
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment(attachment);

    await this.core.bindSlug(slug);
    try {
      const hello = await this.core.hello(attachment);
      if (hello === null) this.tryClose(server, 1011, 'unavailable');
      else this.send(server, hello);
    } catch (err) {
      this.log.error('room.hello_failed', { err });
      this.tryClose(server, 1011, 'unavailable');
    }
    return new Response(null, { status: 101, webSocket: client });
  }

  override async webSocketMessage(ws: WebSocket, data: string | ArrayBuffer): Promise<void> {
    const attachment = ws.deserializeAttachment() as Attachment | null;
    if (!attachment) {
      this.tryClose(ws, CLOSE_POLICY, 'policy');
      return;
    }
    // Message binaire, trop gros ou au-delà de 5/s : fermeture 1008.
    if (
      typeof data !== 'string' ||
      new TextEncoder().encode(data).length > MAX_CLIENT_MESSAGE_BYTES
    ) {
      this.tryClose(ws, CLOSE_POLICY, 'policy');
      return;
    }
    const now = Date.now();
    const w = this.windows.get(ws);
    if (!w || now - w.start >= 1000) this.windows.set(ws, { start: now, count: 1 });
    else {
      w.count += 1;
      if (w.count > MAX_CLIENT_MESSAGES_PER_SECOND) {
        this.tryClose(ws, CLOSE_POLICY, 'rate');
        return;
      }
    }

    let json: unknown;
    try {
      json = JSON.parse(data);
    } catch {
      this.tryClose(ws, CLOSE_POLICY, 'invalid');
      return;
    }
    // Un type inconnu est ignoré ; un message d'un type connu mais mal formé ferme la socket.
    const type = (json as { t?: unknown } | null)?.t;
    if (typeof type !== 'string' || !['place_bet', 'cash_out', 'ping'].includes(type)) return;
    const parsed = v.safeParse(ClientMessage, json);
    if (!parsed.success) {
      this.tryClose(ws, CLOSE_POLICY, 'invalid');
      return;
    }
    try {
      const reply = await this.core.onMessage(attachment, parsed.output);
      if (reply) this.send(ws, reply);
    } catch (err) {
      this.log.error('room.message_failed', { err });
      this.send(ws, { v: 1, t: 'error', code: 'internal_error' });
    }
  }

  override webSocketClose(ws: WebSocket, code: number): void {
    // Le pari reste en jeu (E-5). Réponse de fermeture obligatoire sauf codes réservés.
    if (code !== 1005 && code !== 1006) this.tryClose(ws, code, 'bye');
  }

  override webSocketError(): void {
    // Rien à faire : la socket est déjà perdue, l'état de jeu ne dépend pas d'elle.
  }

  override async alarm(): Promise<void> {
    await this.core.tick();
  }
}
