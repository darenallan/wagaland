import * as v from 'valibot';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ServerMessage, verifyCrashRound } from '@vinbet/shared/games/crash';
import { Round } from '@vinbet/shared/schemas';
import { getSystemAccounts, getUserAccounts } from '../src/modules/wallet/accounts.ts';
import { depositEntry } from '../src/modules/wallet/operations.ts';
import { postEntry } from '../src/modules/wallet/post-entry.ts';
import {
  BF_PHONE,
  ORIGIN,
  call,
  errorCode,
  get,
  patch,
  resetDb,
  signIn,
  withSql,
} from './helpers.ts';
import {
  cleanRounds,
  restoreEnvol,
  setEnvolStatus,
  snapshotEnvol,
  uid,
  withGamesSql,
} from './games-helpers.ts';

let snapshot: Awaited<ReturnType<typeof snapshotEnvol>>;
const sockets: WebSocket[] = [];

beforeAll(async () => {
  await withGamesSql(async (sql) => {
    snapshot = await snapshotEnvol(sql);
    await setEnvolStatus(sql, 'live');
    await cleanRounds(sql);
  });
});
afterAll(async () => {
  for (const ws of sockets) {
    try {
      ws.close(1000);
    } catch {
      // déjà fermée
    }
  }
  await withGamesSql((sql) => restoreEnvol(sql, snapshot));
});
beforeEach(resetDb);

async function activeUser(phone = BF_PHONE) {
  const s = await signIn(phone);
  const res = await patch(
    '/api/me',
    { firstName: 'Awa', lastName: 'Traoré' },
    { cookie: s.cookie },
  );
  expect(res.status).toBe(200);
  return s;
}

async function fund(userId: string, amount: number) {
  await withSql(async (sql) => {
    const ctx = { user: await getUserAccounts(sql, userId), system: await getSystemAccounts(sql) };
    await sql.begin((tx) => postEntry(tx, depositEntry(ctx, uid(), amount)));
  });
}

function wsRequest(cookie: string | null, headers: Record<string, string> = {}) {
  return call('/api/games/envol/ws', {
    headers: {
      Upgrade: 'websocket',
      Origin: ORIGIN,
      'cf-connecting-ip': '198.51.100.7',
      ...(cookie ? { cookie } : {}),
      ...headers,
    },
  });
}

interface Client {
  ws: WebSocket;
  messages: ServerMessage[];
  closed: Promise<{ code: number }>;
  send(m: unknown): void;
  waitFor<T extends ServerMessage['t']>(
    type: T,
    pred?: (m: Extract<ServerMessage, { t: T }>) => boolean,
    ms?: number,
  ): Promise<Extract<ServerMessage, { t: T }>>;
}

async function connect(cookie: string): Promise<Client> {
  const res = await wsRequest(cookie);
  expect(res.status).toBe(101);
  const ws = res.webSocket;
  if (!ws) throw new Error('pas de WebSocket');
  ws.accept();
  sockets.push(ws);
  const messages: ServerMessage[] = [];
  const waiters: (() => void)[] = [];
  ws.addEventListener('message', (ev) => {
    const parsed = v.safeParse(ServerMessage, JSON.parse(String(ev.data)));
    expect(parsed.success, String(ev.data)).toBe(true);
    if (parsed.success) messages.push(parsed.output);
    for (const w of waiters.splice(0)) w();
  });
  const closed = new Promise<{ code: number }>((resolve) => {
    ws.addEventListener('close', (ev) => resolve({ code: ev.code }));
  });
  return {
    ws,
    messages,
    closed,
    send: (m) => ws.send(typeof m === 'string' ? m : JSON.stringify(m)),
    async waitFor(type, pred = () => true, ms = 8000) {
      const deadline = Date.now() + ms;
      for (;;) {
        const found = messages.find(
          (m): m is Extract<ServerMessage, { t: typeof type }> =>
            m.t === type && pred(m as Extract<ServerMessage, { t: typeof type }>),
        );
        if (found) return found;
        const left = deadline - Date.now();
        if (left <= 0) throw new Error(`message ${type} non reçu`);
        await new Promise<void>((resolve) => {
          waiters.push(resolve);
          setTimeout(resolve, left);
        });
      }
    },
  };
}

describe('GET /api/games/:slug/ws — contrôles avant la mise à niveau (critère 13)', () => {
  it('sans en-tête Upgrade : 400', async () => {
    const { cookie } = await activeUser();
    const res = await call('/api/games/envol/ws', {
      headers: { Origin: ORIGIN, cookie },
    });
    expect(res.status).toBe(400);
  });

  it('Origin étrangère ou absente : 403 origin_forbidden', async () => {
    const { cookie } = await activeUser();
    const foreign = await wsRequest(cookie, { Origin: 'https://evil.example' });
    expect(foreign.status).toBe(403);
    expect(await errorCode(foreign)).toBe('origin_forbidden');
    const res = await call('/api/games/envol/ws', {
      headers: { Upgrade: 'websocket', cookie },
    });
    expect(res.status).toBe(403);
  });

  it('sans session : 401 ; profil incomplet : 403', async () => {
    const none = await wsRequest(null);
    expect(none.status).toBe(401);
    const s = await signIn();
    const pending = await wsRequest(s.cookie);
    expect(pending.status).toBe(403);
    expect(await errorCode(pending)).toBe('profile_incomplete');
  });

  it("jeu non live : 409 game_unavailable ; jeu inconnu ou d'un autre moteur : 404", async () => {
    const { cookie } = await activeUser();
    await withGamesSql((sql) => setEnvolStatus(sql, 'maintenance'));
    try {
      const res = await wsRequest(cookie);
      expect(res.status).toBe(409);
      expect(await errorCode(res)).toBe('game_unavailable');
    } finally {
      await withGamesSql((sql) => setEnvolStatus(sql, 'live'));
    }
    const other = await call('/api/games/la-roue/ws', {
      headers: { Upgrade: 'websocket', Origin: ORIGIN, cookie },
    });
    expect(other.status).toBe(404);
    const unknown = await call('/api/games/nexiste-pas/ws', {
      headers: { Upgrade: 'websocket', Origin: ORIGIN, cookie },
    });
    expect(unknown.status).toBe(404);
  });

  it('les en-têtes internes envoyés par le client sont ignorés', async () => {
    const { cookie } = await activeUser();
    const res = await wsRequest(cookie, {
      'x-vb-user': '00000000-0000-4000-8000-000000000000',
      'x-vb-session': '00000000-0000-4000-8000-000000000000',
    });
    expect(res.status).toBe(101);
    const ws = res.webSocket;
    ws?.accept();
    if (ws) sockets.push(ws);
  });
});

describe("WebSocket d'Envol, de bout en bout (Durable Object réel)", () => {
  it('hello valide (manche BETTING, graine et résultat cachés), ping/pong, pari accepté, solde débité', async () => {
    const { cookie, userId } = await activeUser();
    await fund(userId, 10_000);
    const c = await connect(cookie);
    const hello = await c.waitFor('hello');
    expect(hello.round?.phase).toBe('BETTING');
    expect(hello.round?.serverSeed).toBeNull();
    expect(hello.round?.resultM100).toBeNull();
    expect(hello.round?.commitment).toMatch(/^[0-9a-f]{64}$/);
    expect(hello.limits).toMatchObject({ minBet: 250, maxBet: 500_000, maxPayout: 5_000_000 });
    expect(hello.myBet).toBeNull();
    expect(JSON.stringify(hello)).not.toMatch(/balance|solde/i);

    c.send({ v: 1, t: 'ping', n: 7 });
    expect((await c.waitFor('pong')).n).toBe(7);

    const clientRef = uid();
    c.send({ v: 1, t: 'place_bet', clientRef, stake: 1000, autoCashoutM100: 150 });
    const accepted = await c.waitFor('bet_accepted', (m) => m.clientRef === clientRef);
    expect(accepted.bet).toMatchObject({ stake: 1000, autoCashoutM100: 150, status: 'PLACED' });
    const wallet = await get('/api/wallet', { cookie });
    expect(await wallet.json()).toMatchObject({ available: 9000 });

    // Même clientRef : même pari, aucun second débit.
    c.send({ v: 1, t: 'place_bet', clientRef, stake: 1000, autoCashoutM100: 150 });
    await new Promise((r) => setTimeout(r, 300));
    expect(c.messages.filter((m) => m.t === 'bet_accepted')).toHaveLength(2);
    expect(await (await get('/api/wallet', { cookie })).json()).toMatchObject({ available: 9000 });
    c.ws.close(1000);
  });

  it('hors bornes : bet_rejected bet_out_of_range ; solde insuffisant : insufficient_funds', async () => {
    const { cookie, userId } = await activeUser();
    await fund(userId, 1000);
    const c = await connect(cookie);
    await c.waitFor('hello');
    const a = uid();
    c.send({ v: 1, t: 'place_bet', clientRef: a, stake: 100 });
    expect((await c.waitFor('bet_rejected', (m) => m.clientRef === a)).code).toBe(
      'bet_out_of_range',
    );
    const b = uid();
    c.send({ v: 1, t: 'place_bet', clientRef: b, stake: 5000 });
    expect((await c.waitFor('bet_rejected', (m) => m.clientRef === b)).code).toBe(
      'insufficient_funds',
    );
    c.ws.close(1000);
  });

  it('message de plus de 1 Kio, JSON invalide, type connu mal formé : fermeture 1008 ; type inconnu : ignoré', async () => {
    const { cookie } = await activeUser();
    const big = await connect(cookie);
    await big.waitFor('hello');
    big.send(JSON.stringify({ v: 1, t: 'ping', n: 1, pad: 'x'.repeat(1100) }));
    expect((await big.closed).code).toBe(1008);

    const bad = await connect(cookie);
    await bad.waitFor('hello');
    bad.send('{pas du json');
    expect((await bad.closed).code).toBe(1008);

    const malformed = await connect(cookie);
    await malformed.waitFor('hello');
    malformed.send({ v: 1, t: 'place_bet', clientRef: 'pas-un-uuid', stake: 1000 });
    expect((await malformed.closed).code).toBe(1008);

    const unknown = await connect(cookie);
    await unknown.waitFor('hello');
    unknown.send({ v: 1, t: 'inconnu' });
    unknown.send({ v: 1, t: 'ping', n: 3 });
    expect((await unknown.waitFor('pong')).n).toBe(3);
    unknown.ws.close(1000);
  });

  it('plus de 5 messages par seconde : fermeture 1008', async () => {
    const { cookie } = await activeUser();
    const c = await connect(cookie);
    await c.waitFor('hello');
    for (let i = 0; i < 8; i += 1) c.send({ v: 1, t: 'ping', n: i });
    expect((await c.closed).code).toBe(1008);
  });

  it('au plus 2 sockets par joueur : la plus ancienne est fermée (4000)', async () => {
    const { cookie } = await activeUser();
    const first = await connect(cookie);
    await first.waitFor('hello');
    const second = await connect(cookie);
    await second.waitFor('hello');
    const third = await connect(cookie);
    await third.waitFor('hello');
    expect((await first.closed).code).toBe(4000);
    second.ws.close(1000);
    third.ws.close(1000);
  });
});

describe('manches publiques (critère 14)', () => {
  async function endedRound() {
    const rows = await withGamesSql(async (sql) => {
      const id = (await sql<{ id: string }[]>`SELECT id FROM games WHERE slug = 'envol'`)[0]?.id;
      const seed = 'ab'.repeat(32);
      const { commitmentOf } = await import('@vinbet/shared/games/crash');
      const commitment = await commitmentOf(seed);
      const open = await sql<{ id: string; nonce: number }[]>`
        INSERT INTO game_rounds (game_id, nonce, commitment, config, betting_ends_at)
        SELECT ${id!}, COALESCE(max(nonce), 0) + 1, ${commitment}, ${sql.json(snapshot.config)}, now()
          FROM game_rounds WHERE game_id = ${id!}
        RETURNING id, nonce`;
      const rid = open[0]?.id ?? '';
      await sql`UPDATE game_rounds SET status = 'RUNNING', started_at = now() WHERE id = ${rid}`;
      const { crashRound } = await import('@vinbet/shared/games/crash');
      const { m100 } = await crashRound(seed, open[0]?.nonce ?? 0, 9700, 100_000);
      await sql`UPDATE game_rounds SET status = 'ENDED', server_seed = ${seed}, result_m100 = ${m100}, ended_at = now() WHERE id = ${rid}`;
      const pending = await sql<{ id: string }[]>`
        INSERT INTO game_rounds (game_id, nonce, commitment, config, betting_ends_at)
        SELECT ${id!}, COALESCE(max(nonce), 0) + 1, ${commitment}, ${sql.json(snapshot.config)}, now()
          FROM game_rounds WHERE game_id = ${id!}
        RETURNING id`;
      return {
        ended: rid,
        open: pending[0]?.id ?? '',
        seed,
        commitment,
        nonce: open[0]?.nonce ?? 0,
        m100,
      };
    });
    return rows;
  }

  it('GET /rounds et /rounds/:id : manche terminée recalculable, sans donnée de joueur, no-store', async () => {
    const r = await endedRound();
    const list = await get('/api/games/envol/rounds?limit=5');
    expect(list.status).toBe(200);
    expect(list.headers.get('cache-control')).toBe('no-store');
    const body = await list.json<{ items: unknown[] }>();
    expect(body.items.length).toBeGreaterThan(0);
    expect(body.items.length).toBeLessThanOrEqual(5);
    for (const item of body.items) expect(v.safeParse(Round, item).success).toBe(true);

    const one = await get(`/api/games/envol/rounds/${r.ended}`);
    expect(one.status).toBe(200);
    const round = await one.json<v.InferOutput<typeof Round>>();
    expect(v.safeParse(Round, round).success).toBe(true);
    expect(Object.keys(round).sort()).toEqual([
      'capM100',
      'commitment',
      'endedAt',
      'id',
      'nonce',
      'resultM100',
      'rtpBp',
      'serverSeed',
    ]);
    expect(
      await verifyCrashRound({
        serverSeed: round.serverSeed,
        nonce: round.nonce,
        commitment: round.commitment,
        resultM100: round.resultM100,
        rtpBp: round.rtpBp,
        capM100: round.capM100,
      }),
    ).toEqual({ commitmentOk: true, resultOk: true });
  });

  it('manche non terminée, inconnue ou mal formée : 404 round_not_found identique ; limite invalide : 400', async () => {
    const r = await endedRound();
    for (const id of [r.open, uid(), 'pas-un-uuid']) {
      const res = await get(`/api/games/envol/rounds/${id}`);
      expect(res.status).toBe(404);
      expect(await errorCode(res)).toBe('round_not_found');
    }
    expect((await get('/api/games/envol/rounds?limit=0')).status).toBe(400);
    expect((await get('/api/games/envol/rounds?limit=21')).status).toBe(400);
    expect((await get('/api/games/la-roue/rounds')).status).toBe(404);
    await withGamesSql(cleanRounds);
  });
});
