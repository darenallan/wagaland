import { env } from 'cloudflare:workers';
import { crashRound, newServerSeed, type ServerMessage } from '@vinbet/shared/games/crash';
import { CrashRoomCore, type RoomDeps, type RoomTransport } from '../src/games/crash-room-core.ts';
import type { Env } from '../src/env.ts';
import { closeSql, createSql, type Sql } from '../src/lib/db.ts';
import { createLogger, type LogSink } from '../src/lib/logger.ts';
import { depositEntry } from '../src/modules/wallet/operations.ts';
import { getSystemAccounts } from '../src/modules/wallet/accounts.ts';
import { postEntry } from '../src/modules/wallet/post-entry.ts';
import { cancelRoundsForTests } from './games-reset.ts';
import { createTestUser, uid } from './ledger-helpers.ts';

export { uid };

/** Connexion de test (plusieurs connexions pour la concurrence). */
export async function withGamesSql<T>(fn: (sql: Sql) => Promise<T>, max = 10): Promise<T> {
  const sql = createSql(env as unknown as Env, { max });
  try {
    return await fn(sql);
  } finally {
    await closeSql(sql);
  }
}

export interface Player {
  readonly id: string;
  readonly sessionId: string;
  readonly cash: string;
}

/** Joueur `ACTIVE` avec une session valide et `funds` XOF (dépôt crédité par le grand livre). */
export async function makePlayer(sql: Sql, funds: number): Promise<Player> {
  const { id, accounts } = await createTestUser(sql);
  await sql`UPDATE users SET status = 'ACTIVE', first_name = 'Test', last_name = 'Joueur' WHERE id = ${id}`;
  const rows = await sql<{ id: string }[]>`
    INSERT INTO sessions (user_id, token_hash, idle_expires_at, absolute_expires_at)
    VALUES (${id}, ${crypto.getRandomValues(new Uint8Array(32))}, now() + interval '1 day', now() + interval '2 days')
    RETURNING id`;
  if (funds > 0) {
    const ctx = { user: accounts, system: await getSystemAccounts(sql) };
    await sql.begin((tx) => postEntry(tx, depositEntry(ctx, uid(), funds)));
  }
  return { id, sessionId: rows[0]?.id ?? '', cash: accounts.cash };
}

export async function balanceOfPlayer(sql: Sql, player: Player): Promise<number> {
  const rows = await sql<{ balance: number }[]>`
    SELECT balance FROM ledger_accounts WHERE id = ${player.cash}`;
  return rows[0]?.balance ?? Number.NaN;
}

export async function houseBalance(sql: Sql): Promise<number> {
  const rows = await sql<{ balance: number }[]>`
    SELECT balance FROM ledger_accounts WHERE kind = 'house'`;
  return rows[0]?.balance ?? Number.NaN;
}

/** Instantané du jeu `envol`, restauré après les tests (le statut et la config sont modifiés). */
export async function snapshotEnvol(
  sql: Sql,
): Promise<{ status: string; config: Record<string, unknown> }> {
  const rows = await sql<{ status: string; config: Record<string, unknown> }[]>`
    SELECT status, config FROM games WHERE slug = 'envol'`;
  const row = rows[0];
  if (!row) throw new Error('jeu envol absent');
  return row;
}

export async function restoreEnvol(
  sql: Sql,
  snap: { status: string; config: Record<string, unknown> },
): Promise<void> {
  await sql`UPDATE games SET status = ${snap.status}, config = ${sql.json(snap.config)} WHERE slug = 'envol'`;
}

export async function setEnvolStatus(sql: Sql, status: string): Promise<void> {
  await sql`UPDATE games SET status = ${status} WHERE slug = 'envol'`;
}

export async function envolId(sql: Sql): Promise<string> {
  const rows = await sql<{ id: string }[]>`SELECT id FROM games WHERE slug = 'envol'`;
  return rows[0]?.id ?? '';
}

/** Annule les manches ouvertes d'un test précédent et rembourse leurs paris (les manches ne se suppriment pas). */
export async function cleanRounds(sql: Sql): Promise<void> {
  await cancelRoundsForTests(sql);
}

/** Prochain numéro de manche d'Envol. */
export async function nextNonce(sql: Sql): Promise<number> {
  const rows = await sql<{ n: number }[]>`
    SELECT COALESCE(max(nonce), 0) + 1 AS n FROM game_rounds
     WHERE game_id = (SELECT id FROM games WHERE slug = 'envol')`;
  return rows[0]?.n ?? 1;
}

/** Graine dont la manche `nonce` donne un résultat satisfaisant `accept` (recherche par tirages aléatoires). */
export async function seedFor(
  nonce: number,
  accept: (m100: number) => boolean,
  rtpBp = 9700,
  capM100 = 100_000,
): Promise<string> {
  for (let i = 0; i < 100_000; i += 1) {
    const seed = newServerSeed();
    if (accept((await crashRound(seed, nonce, rtpBp, capM100)).m100)) return seed;
  }
  throw new Error('aucune graine trouvée');
}

// --- Harnais du cœur de salle : horloge simulée, stockage et transport en mémoire -------------------------

export interface Sent {
  readonly userId: string | null;
  readonly message: ServerMessage;
}

export class MemoryTransport implements RoomTransport {
  readonly sent: Sent[] = [];
  readonly closed: { userId: string; code: number }[] = [];
  readonly users = new Set<string>();
  connectedUserIds(): string[] {
    return [...this.users];
  }
  sendToUser(userId: string, message: ServerMessage): void {
    this.sent.push({ userId, message });
  }
  broadcast(message: ServerMessage): void {
    this.sent.push({ userId: null, message });
  }
  closeUser(userId: string, code: number): void {
    this.closed.push({ userId, code });
  }
  of<T extends ServerMessage['t']>(type: T, userId?: string): Extract<ServerMessage, { t: T }>[] {
    return this.sent
      .filter(
        (s) =>
          s.message.t === type &&
          (userId === undefined || s.userId === userId || s.userId === null),
      )
      .map((s) => s.message as Extract<ServerMessage, { t: T }>);
  }
}

export class MemoryStorage {
  readonly data = new Map<string, unknown>();
  get = <T>(key: string): Promise<T | undefined> =>
    Promise.resolve(this.data.get(key) as T | undefined);
  put = (key: string, value: unknown): Promise<void> => {
    this.data.set(key, structuredClone(value));
    return Promise.resolve();
  };
  deletePrefix = (prefix: string): Promise<void> => {
    for (const k of [...this.data.keys()]) if (k.startsWith(prefix)) this.data.delete(k);
    return Promise.resolve();
  };
  listPrefix = <T>(prefix: string): Promise<T[]> =>
    Promise.resolve(
      [...this.data.entries()]
        .filter(([k]) => k.startsWith(prefix))
        .map(([, v]) => structuredClone(v) as T),
    );
}

export interface Harness {
  core: CrashRoomCore;
  transport: MemoryTransport;
  storage: MemoryStorage;
  logs: string[];
  /** Décalage de l'horloge simulée par rapport à l'horloge réelle (la base garde la sienne). */
  clock: { offset: number; setNow(ms: number): void; now(): number };
  alarms: number[];
  /** `true` : toute écriture en base de la salle échoue (panne simulée). */
  failDb: { value: boolean };
  seeds: string[];
  /** Dernier message d'accueil renvoyé par la salle (test). */
  hello: ServerMessage | null;
}

/** Cœur de salle sur la VRAIE base de test, avec horloge, stockage et sockets simulés. */
export async function makeHarness(
  existing?: { storage: MemoryStorage; clock?: Harness['clock'] },
  slug = 'envol',
): Promise<Harness> {
  const storage = existing?.storage ?? new MemoryStorage();
  const transport = new MemoryTransport();
  const logs: string[] = [];
  const alarms: number[] = [];
  const failDb = { value: false };
  const seeds: string[] = [];
  const clock =
    existing?.clock ??
    ({
      offset: 0,
      now() {
        return Date.now() + this.offset;
      },
      setNow(ms: number) {
        this.offset = ms - Date.now();
      },
    } satisfies Harness['clock']);
  const sink: LogSink = (line) => {
    logs.push(line);
  };
  const deps: RoomDeps = {
    now: () => clock.now(),
    setAlarm: (at) => {
      alarms.push(at);
      return Promise.resolve();
    },
    storage,
    withSql: async <T>(fn: (sql: Sql) => Promise<T>) => {
      if (failDb.value) throw new Error('panne de base simulée');
      return withGamesSql(fn, 5);
    },
    transport,
    log: createLogger('debug', {}, sink),
    newSeed: () => seeds.shift() ?? newServerSeed(),
    newId: () => crypto.randomUUID(),
    later: () => undefined,
  };
  const core = new CrashRoomCore(deps);
  await core.load();
  await core.bindSlug(slug);
  return { core, transport, storage, logs, clock, alarms, failDb, seeds, hello: null };
}
