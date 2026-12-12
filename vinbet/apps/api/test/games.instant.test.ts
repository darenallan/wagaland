import * as v from 'valibot';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  commitmentOf,
  drawerFor,
  instantPayout,
  parseCoinflipConfig,
  parseDiceConfig,
  parseWheelConfig,
  resolveCoinflip,
  resolveDice,
  resolveWheel,
} from '@vinbet/shared/games/crash';
import {
  Bet,
  BetList,
  OpenBet,
  OpenBetResponse,
  RotateSeedResult,
  Rules,
  SeedInfo,
} from '@vinbet/shared/schemas';
import { BF_PHONE, call, errorCode, errorDetails, get, post, resetDb, withSql } from './helpers.ts';
import {
  GAMES,
  act,
  cashOf,
  derivedSeed,
  placeBet,
  player,
  read,
  restoreGames,
  setAllLive,
  setGame,
  snapshotGames,
  uid,
  type GameSnapshot,
  type SeedInfoBody,
  type TestPlayer,
} from './instant-helpers.ts';
import { withGamesSql } from './games-helpers.ts';

let snapshot: GameSnapshot[];
beforeAll(async () => {
  await withGamesSql(async (sql) => {
    snapshot = await snapshotGames(sql);
    await setAllLive(sql);
  });
});
afterAll(async () => {
  await withGamesSql((sql) => restoreGames(sql, snapshot));
});
beforeEach(resetDb);

const PHONE_A = BF_PHONE;
const PHONE_B = '70123457';

function putSeed(p: TestPlayer, body: unknown) {
  return call('/api/seeds/client-seed', {
    method: 'PUT',
    headers: {
      'content-type': 'application/json',
      origin: 'http://localhost:5173',
      cookie: p.cookie,
      'cf-connecting-ip': p.ip,
    },
    body: JSON.stringify(body),
  });
}

async function seedOf(p: TestPlayer): Promise<SeedInfoBody> {
  const res = await read(p, '/api/seeds/current');
  expect(res.status).toBe(200);
  return v.parse(SeedInfo, await res.json());
}

describe('règles publiques (GET /api/games/:slug/rules)', () => {
  it('publiques, no-store, conformes au schéma, limites effectives', async () => {
    for (const slug of Object.values(GAMES)) {
      const res = await get(`/api/games/${slug}/rules`);
      expect(res.status).toBe(200);
      expect(res.headers.get('cache-control')).toBe('no-store');
      const rules = v.parse(Rules, await res.json());
      expect(rules.limits.minBet).toBe(250);
      expect(rules.limits.maxBet).toBeLessThanOrEqual(500_000);
      expect(rules.rtpBp).toBe(9700);
    }
    const wheel = v.parse(Rules, await (await get(`/api/games/${GAMES.wheel}/rules`)).json());
    const table = wheel.rules.table as { m100: number; count: number }[];
    expect(table.reduce((a, r) => a + r.count, 0)).toBe(50);
    const mines = v.parse(Rules, await (await get(`/api/games/${GAMES.mines}/rules`)).json());
    expect(Object.keys(mines.rules.table as object)).toEqual(['1', '3', '5', '10']);
  });

  it("jeu d'un autre moteur, inconnu ou masqué : 404 not_found identique", async () => {
    for (const slug of ['envol', 'inconnu', 'Bad_Slug']) {
      const res = await get(`/api/games/${slug}/rules`);
      expect(res.status).toBe(404);
      expect(await errorCode(res)).toBe('not_found');
    }
    await withGamesSql((sql) => setGame(sql, GAMES.dice, { status: 'hidden' }));
    expect((await get(`/api/games/${GAMES.dice}/rules`)).status).toBe(404);
    await withGamesSql((sql) => setGame(sql, GAMES.dice, { status: 'live' }));
  });

  it('configuration invalide (RTP hors tolérance) : 409 game_unavailable, jamais de valeur par défaut', async () => {
    const original = snapshot.find((g) => g.slug === GAMES.coinflip)?.config ?? {};
    await withGamesSql((sql) =>
      setGame(sql, GAMES.coinflip, { config: { ...original, winM100: 150 } }),
    );
    try {
      const res = await get(`/api/games/${GAMES.coinflip}/rules`);
      expect(res.status).toBe(409);
      expect(await errorCode(res)).toBe('game_unavailable');
    } finally {
      await withGamesSql((sql) => setGame(sql, GAMES.coinflip, { config: original }));
    }
  });
});

describe('accès', () => {
  it('sans session : 401 ; sans Origin : 403 ; sans Idempotency-Key : 400', async () => {
    const anon = await post(
      `/api/games/${GAMES.coinflip}/bets`,
      { stake: 1000, side: 'pile' },
      {
        headers: { 'Idempotency-Key': uid() },
      },
    );
    expect(anon.status).toBe(401);
    expect((await get('/api/seeds/current')).status).toBe(401);

    const p = await player(PHONE_A, 10_000);
    const noOrigin = await post(
      `/api/games/${GAMES.coinflip}/bets`,
      { stake: 1000, side: 'pile' },
      { cookie: p.cookie, ip: p.ip, origin: null, headers: { 'Idempotency-Key': uid() } },
    );
    expect(noOrigin.status).toBe(403);
    expect(await errorCode(noOrigin)).toBe('origin_forbidden');

    const noKey = await post(
      `/api/games/${GAMES.coinflip}/bets`,
      { stake: 1000, side: 'pile' },
      {
        cookie: p.cookie,
        ip: p.ip,
      },
    );
    expect(noKey.status).toBe(400);
    expect(await errorCode(noKey)).toBe('validation_failed');
    expect(await cashOf(p.userId)).toBe(10_000);
  });

  it('corps strict : aucun champ inconnu (résultat, paiement, joueur, nonce) ni valeur non entière', async () => {
    const p = await player(PHONE_A, 10_000);
    const bad: unknown[] = [
      { stake: 1000, side: 'pile', payout: 99999 },
      { stake: 1000, side: 'pile', userId: p.userId },
      { stake: 1000, side: 'pile', nonce: 1 },
      { stake: 1000, side: 'pile', result: { side: 'pile' } },
      { stake: 1000.5, side: 'pile' },
      { stake: '1000', side: 'pile' },
      { stake: 0, side: 'pile' },
      { stake: 1000, side: 'tranche' },
      { stake: 1000 },
    ];
    for (const body of bad) {
      const res = await placeBet(p, GAMES.coinflip, body);
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
    expect((await placeBet(p, GAMES.dice, { stake: 1000, side: 'pile' })).status).toBe(400);
    expect(await cashOf(p.userId)).toBe(10_000);
  });

  it('un compte PENDING_PROFILE reçoit profile_incomplete', async () => {
    const { signIn } = await import('./helpers.ts');
    const s = await signIn(PHONE_B, 'BF', { ip: '198.51.100.250' });
    const res = await post(
      `/api/games/${GAMES.coinflip}/bets`,
      { stake: 1000, side: 'pile' },
      {
        cookie: s.cookie,
        ip: '198.51.100.250',
        headers: { 'Idempotency-Key': uid() },
      },
    );
    expect(res.status).toBe(403);
    expect(await errorCode(res)).toBe('profile_incomplete');
  });
});

describe('paris à règlement immédiat', () => {
  it('Pile ou Face : écritures exactes, schéma du contrat, rejeu identique sans second débit', async () => {
    const p = await player(PHONE_A, 100_000);
    const key = uid();
    const res = await placeBet(p, GAMES.coinflip, { stake: 1000, side: 'pile' }, key);
    expect(res.status).toBe(201);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const bet = v.parse(Bet, await res.json());
    expect(bet.game).toBe(GAMES.coinflip);
    expect(bet.params).toEqual({ side: 'pile' });
    expect(bet.seed.revealedSeed).toBeNull();
    expect(bet.seed.nonce).toBe(1);
    const won = bet.status === 'WON';
    expect(bet.payout).toBe(won ? instantPayout(1000, 194) : null);
    expect(await cashOf(p.userId)).toBe(100_000 - 1000 + (won ? 1940 : 0));

    const again = await placeBet(p, GAMES.coinflip, { stake: 1000, side: 'pile' }, key);
    expect(again.status).toBe(200);
    expect((await again.json<{ id: string }>()).id).toBe(bet.id);
    expect(await cashOf(p.userId)).toBe(100_000 - 1000 + (won ? 1940 : 0));

    const conflict = await placeBet(p, GAMES.coinflip, { stake: 2000, side: 'pile' }, key);
    expect(conflict.status).toBe(409);
    expect(await errorCode(conflict)).toBe('idempotency_conflict');
    const other = await placeBet(p, GAMES.coinflip, { stake: 1000, side: 'face' }, key);
    expect(await errorCode(other)).toBe('idempotency_conflict');
  });

  it('Dés Duel et La Roue : paiement = ⌊mise × m100 / 100⌋, WON seulement si payé', async () => {
    const p = await player(PHONE_A, 200_000);
    for (const slug of [GAMES.dice, GAMES.wheel]) {
      for (let i = 0; i < 6; i += 1) {
        const before = await cashOf(p.userId);
        const res = await placeBet(p, slug, { stake: 777 });
        expect(res.status).toBe(201);
        const bet = v.parse(Bet, await res.json());
        const payout = instantPayout(777, bet.m100);
        expect(bet.status).toBe(bet.m100 > 0 ? 'WON' : 'LOST');
        expect(bet.payout).toBe(bet.m100 > 0 ? payout : null);
        expect(await cashOf(p.userId)).toBe(before - 777 + (bet.m100 > 0 ? payout : 0));
      }
    }
  });

  it('bornes : bet_out_of_range avec min/max effectifs, rien de débité, nonce intact', async () => {
    const p = await player(PHONE_A, 2_000_000);
    for (const stake of [249, 500_001, 9_000_000]) {
      const res = await placeBet(p, GAMES.wheel, { stake });
      expect(res.status).toBe(422);
      expect(await errorCode(res)).toBe('bet_out_of_range');
      expect(await errorDetails(res)).toEqual({ min: 250, max: 500_000 });
    }
    expect(await cashOf(p.userId)).toBe(2_000_000);
    expect((await seedOf(p)).nextNonce).toBe(1);
  });

  it('mise maximale effective : le paiement maximal est respecté (jamais tronqué)', async () => {
    await withGamesSql(async (sql) => {
      const original = snapshot.find((g) => g.slug === GAMES.coinflip)?.config ?? {};
      await setGame(sql, GAMES.coinflip, {
        config: { ...original, maxBet: 100_000, maxPayout: 150_000 },
      });
    });
    try {
      const p = await player(PHONE_A, 500_000);
      // 150 000 × 100 / 194 = 77 319 : plus haut que ça, le gain dépasserait le plafond.
      const res = await placeBet(p, GAMES.coinflip, { stake: 80_000, side: 'face' });
      expect(res.status).toBe(422);
      expect(await errorDetails(res)).toEqual({ min: 250, max: 77_319 });
      expect((await placeBet(p, GAMES.coinflip, { stake: 77_319, side: 'face' })).status).toBe(201);
    } finally {
      const original = snapshot.find((g) => g.slug === GAMES.coinflip)?.config ?? {};
      await withGamesSql((sql) => setGame(sql, GAMES.coinflip, { config: original }));
    }
  });

  it('solde insuffisant : 422, aucune écriture, nonce intact', async () => {
    const p = await player(PHONE_A, 500);
    const res = await placeBet(p, GAMES.dice, { stake: 1000 });
    expect(res.status).toBe(422);
    expect(await errorCode(res)).toBe('insufficient_funds');
    expect(await cashOf(p.userId)).toBe(500);
    expect((await seedOf(p)).nextNonce).toBe(1);
  });

  it('jeu non `live` ou clé maître absente : 409 game_unavailable', async () => {
    const p = await player(PHONE_A, 10_000);
    await withGamesSql((sql) => setGame(sql, GAMES.wheel, { status: 'maintenance' }));
    const res = await placeBet(p, GAMES.wheel, { stake: 1000 });
    expect(res.status).toBe(409);
    expect(await errorCode(res)).toBe('game_unavailable');
    await withGamesSql((sql) => setGame(sql, GAMES.wheel, { status: 'live' }));

    const noKey = await call(
      `/api/games/${GAMES.wheel}/bets`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'http://localhost:5173',
          cookie: p.cookie,
          'cf-connecting-ip': p.ip,
          'Idempotency-Key': uid(),
        },
        body: JSON.stringify({ stake: 1000 }),
      },
      { GAME_SEED_KEY: 'trop-courte' },
    );
    expect(noKey.status).toBe(409);
    expect(await cashOf(p.userId)).toBe(10_000);
  });
});

describe('équité vérifiable', () => {
  it('après rotation, chaque pari se recalcule à partir de la graine révélée (3 jeux)', async () => {
    const p = await player(PHONE_A, 1_000_000);
    const cfg = {
      coinflip: parseCoinflipConfig(snapshot.find((g) => g.slug === GAMES.coinflip)?.config),
      dice: parseDiceConfig(snapshot.find((g) => g.slug === GAMES.dice)?.config),
      wheel: parseWheelConfig(snapshot.find((g) => g.slug === GAMES.wheel)?.config),
    };
    for (let i = 0; i < 4; i += 1) {
      await placeBet(p, GAMES.coinflip, { stake: 500, side: i % 2 ? 'pile' : 'face' });
      await placeBet(p, GAMES.dice, { stake: 500 });
      await placeBet(p, GAMES.wheel, { stake: 500 });
    }
    // Avant rotation : aucune graine serveur n'apparaît dans l'historique.
    const pre = v.parse(BetList, await (await read(p, `/api/games/${GAMES.wheel}/bets`)).json());
    expect(pre.items).toHaveLength(4);
    expect(pre.items.every((b) => b.seed.revealedSeed === null)).toBe(true);
    expect(pre.items.every((b) => b.config !== undefined)).toBe(true);

    const rot = await act(p, '/api/seeds/rotate', { clientSeed: 'ma-graine-2' }, uid());
    expect(rot.status).toBe(200);
    const rotated = v.parse(RotateSeedResult, await rot.json());
    expect(rotated.revealed.bets).toBe(12);
    expect(rotated.current.index).toBe(rotated.revealed.index + 1);
    expect(rotated.current.clientSeed).toBe('ma-graine-2');
    expect(rotated.current.nextNonce).toBe(1);
    expect(await commitmentOf(rotated.revealed.serverSeed)).toBe(rotated.revealed.commitment);
    expect(rotated.revealed.serverSeed).toBe(await derivedSeed(p.userId, rotated.revealed.index));

    for (const [engine, slug] of [
      ['coinflip', GAMES.coinflip],
      ['dice', GAMES.dice],
      ['wheel', GAMES.wheel],
    ] as const) {
      const list = v.parse(
        BetList,
        await (await read(p, `/api/games/${slug}/bets?limit=50`)).json(),
      );
      expect(list.items).toHaveLength(4);
      for (const b of list.items) {
        expect(b.seed.revealedSeed).toBe(rotated.revealed.serverSeed);
        const draw = await drawerFor(
          b.seed.revealedSeed ?? '',
          engine,
          b.seed.clientSeed,
          b.seed.nonce,
        );
        if (engine === 'coinflip') {
          const r = resolveCoinflip(cfg.coinflip!, b.params as { side: 'pile' | 'face' }, draw);
          expect(b.result).toEqual(r.result);
          expect(b.m100).toBe(r.m100);
        } else if (engine === 'dice') {
          const r = resolveDice(cfg.dice!, {}, draw);
          expect(b.result).toEqual(JSON.parse(JSON.stringify(r.result)));
          expect(b.m100).toBe(r.m100);
        } else {
          const r = resolveWheel(cfg.wheel!, {}, draw);
          expect(b.result).toEqual(r.result);
          expect(b.m100).toBe(r.m100);
        }
      }
    }
  });

  it('paire de graines : lecture, graine client, rotation idempotente, aucune fuite de la graine active', async () => {
    const p = await player(PHONE_A, 50_000);
    const first = await seedOf(p);
    expect(first).toMatchObject({ index: 1, nextNonce: 1, hasOpenBet: false });
    const active = await derivedSeed(p.userId, 1);
    expect(await commitmentOf(active)).toBe(first.commitment);

    for (const clientSeed of ['', 'a b', 'é', 'x'.repeat(33), '../etc']) {
      expect((await putSeed(p, { clientSeed })).status).toBe(400);
    }
    expect((await putSeed(p, { clientSeed: 'ok', extra: 1 })).status).toBe(400);
    const put = await putSeed(p, { clientSeed: 'ma-graine' });
    expect(put.status).toBe(200);
    expect((await put.json<SeedInfoBody>()).clientSeed).toBe('ma-graine');

    const bodies: string[] = [JSON.stringify(first)];
    bodies.push(await (await placeBet(p, GAMES.coinflip, { stake: 500, side: 'pile' })).text());
    bodies.push(await (await read(p, `/api/games/${GAMES.coinflip}/bets`)).text());
    bodies.push(await (await read(p, '/api/seeds/current')).text());
    for (const body of bodies) expect(body).not.toContain(active);
    // Rien en base non plus : la graine active n'est écrite nulle part.
    await withSql(async (sql) => {
      const dump = await sql<{ t: string }[]>`
        SELECT (SELECT string_agg(row_to_json(g)::text, '') FROM game_seeds g)
            || (SELECT string_agg(row_to_json(b)::text, '') FROM bets b) AS t`;
      expect(dump[0]?.t ?? '').not.toContain(active);
    });

    const key = uid();
    const r1 = await act(p, '/api/seeds/rotate', {}, key);
    const r2 = await act(p, '/api/seeds/rotate', {}, key);
    expect(r1.status).toBe(200);
    const a = v.parse(RotateSeedResult, await r1.json());
    const b = v.parse(RotateSeedResult, await r2.json());
    expect(b).toEqual(a);
    expect(a.revealed.serverSeed).toBe(active);
    expect(a.revealed.clientSeed).toBe('ma-graine');
    expect((await seedOf(p)).index).toBe(2);
  });
});

describe('isolement entre joueurs', () => {
  it("l'historique et les parties ne montrent que celles du joueur de la session", async () => {
    const a = await player(PHONE_A, 100_000);
    const b = await player(PHONE_B, 100_000);
    const mine = v.parse(Bet, await (await placeBet(a, GAMES.wheel, { stake: 500 })).json());
    await placeBet(b, GAMES.wheel, { stake: 500 });
    const listA = v.parse(BetList, await (await read(a, `/api/games/${GAMES.wheel}/bets`)).json());
    expect(listA.items.map((x) => x.id)).toEqual([mine.id]);
    // Le joueur B ne peut ni réutiliser la clé de A (autre joueur : pari distinct), ni voir sa paire.
    expect((await seedOf(a)).commitment).not.toBe((await seedOf(b)).commitment);

    const open = await placeBet(a, GAMES.mines, { stake: 1000, mines: 3 });
    expect(open.status).toBe(201);
    const openBet = v.parse(OpenBet, await open.json());
    for (const action of ['reveal', 'cashout']) {
      const res = await act(
        b,
        `/api/games/${GAMES.mines}/bets/${openBet.id}/${action}`,
        action === 'reveal' ? { cell: 0 } : {},
      );
      expect(res.status).toBe(404);
      expect(await errorCode(res)).toBe('bet_not_found');
    }
    const none = v.parse(
      OpenBetResponse,
      await (await read(b, `/api/games/${GAMES.mines}/bets/open`)).json(),
    );
    expect(none.bet).toBeNull();
  });
});
