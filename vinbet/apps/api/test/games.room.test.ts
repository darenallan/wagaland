import * as v from 'valibot';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  ServerMessage,
  m100AtMs,
  runMsFor,
  verifyCrashRound,
  type ClientMessage,
} from '@vinbet/shared/games/crash';
import { runGameJobsWith } from '../src/jobs/games.ts';
import { createLogger } from '../src/lib/logger.ts';
import { hasViolations, runInvariantChecks } from '../src/modules/wallet/invariants.ts';
import {
  MemoryStorage,
  balanceOfPlayer,
  cleanRounds,
  makeHarness,
  makePlayer,
  nextNonce,
  restoreEnvol,
  seedFor,
  setEnvolStatus,
  snapshotEnvol,
  uid,
  withGamesSql,
  type Harness,
  type Player,
} from './games-helpers.ts';

let snapshot: Awaited<ReturnType<typeof snapshotEnvol>>;

beforeAll(async () => {
  await withGamesSql(async (sql) => {
    snapshot = await snapshotEnvol(sql);
    await setEnvolStatus(sql, 'live');
  });
});
afterAll(async () => {
  await withGamesSql((sql) => restoreEnvol(sql, snapshot));
});
beforeEach(async () => {
  await withGamesSql(cleanRounds);
});

const user = (p: Player) => ({ userId: p.id, sessionId: p.sessionId });
const place = (stake: number, auto?: number): ClientMessage => ({
  v: 1,
  t: 'place_bet',
  clientRef: uid(),
  stake,
  ...(auto === undefined ? {} : { autoCashoutM100: auto }),
});

/** Ouvre une manche dont le résultat est choisi, avec les joueurs connectés. */
async function openWith(
  h: Harness,
  players: Player[],
  accept: (m100: number) => boolean = () => true,
): Promise<string> {
  for (const p of players) h.transport.users.add(p.id);
  const nonce = await withGamesSql(nextNonce);
  const seed = await seedFor(nonce, accept);
  h.seeds.push(seed);
  h.hello = await h.core.hello(user(players[0]!));
  expect(h.core.inspect().phase).toBe('BETTING');
  return seed;
}

async function startRound(h: Harness): Promise<number> {
  const round = h.core.inspect().round;
  if (!round) throw new Error('pas de manche');
  h.clock.setNow(round.bettingEndsAtMs + 1);
  await h.core.tick();
  const after = h.core.inspect();
  expect(after.phase, h.logs.join('\n')).toBe('RUNNING');
  return after.round?.startedAtMs ?? 0;
}

async function endRound(h: Harness): Promise<void> {
  const round = h.core.inspect().round;
  if (!round?.startedAtMs) throw new Error('manche non démarrée');
  h.clock.setNow(round.startedAtMs + round.runMs + 1);
  await h.core.tick();
  expect(h.core.inspect().phase).toBe('ENDED');
}

function allValid(h: Harness): void {
  for (const s of h.transport.sent) {
    const r = v.safeParse(ServerMessage, s.message);
    expect(r.success, JSON.stringify(s.message)).toBe(true);
  }
}

describe('manche complète (doc 10/envol § 7)', () => {
  it('ouverture, mises, départ, fin : résultat recalculable, graine cachée avant la fin, round_end personnalisé', async () => {
    await withGamesSql(async (sql) => {
      const a = await makePlayer(sql, 10_000);
      const b = await makePlayer(sql, 10_000);
      const h = await makeHarness();
      const seed = await openWith(h, [a, b], (m) => m >= 300 && m < 100_000);
      const round = h.core.inspect().round;
      expect(round?.serverSeed).toBe(seed);

      await h.core.onMessage(user(a), place(1000, 200));
      await h.core.onMessage(user(b), place(1000, 250));
      expect(h.transport.of('bet_accepted', a.id)).toHaveLength(1);
      expect(await balanceOfPlayer(sql, a)).toBe(9000);

      await startRound(h);
      // Rien de ce qui a été diffusé jusque-là ne contient la graine ni le résultat.
      const before = JSON.stringify(h.transport.sent) + h.logs.join('\n');
      expect(before).not.toContain(seed);
      const hello = h.hello?.t === 'hello' ? h.hello : null;
      expect(hello?.round?.serverSeed).toBeNull();
      expect(hello?.round?.resultM100).toBeNull();

      await endRound(h);
      const end = h.transport.of('round_end', a.id)[0];
      expect(end?.round.serverSeed).toBe(seed);
      expect(end?.round.resultM100).toBe(round?.resultM100);
      expect(end?.you).toMatchObject({ status: 'WON', cashedM100: 200, payout: 2000 });
      expect(h.transport.of('round_end', b.id).at(-1)?.you).toMatchObject({ status: 'WON' });
      // Vérification publique : engagement et résultat.
      const cfg = round?.config;
      expect(
        await verifyCrashRound({
          serverSeed: seed,
          nonce: round?.nonce ?? 0,
          commitment: round?.commitment ?? '',
          resultM100: round?.resultM100 ?? 0,
          rtpBp: cfg?.rtpBp ?? 0,
          capM100: cfg?.capM100 ?? 0,
        }),
      ).toEqual({ commitmentOk: true, resultOk: true });
      expect(await balanceOfPlayer(sql, a)).toBe(11_000);
      allValid(h);
      expect(h.logs.some((l) => l.includes('round.exposure'))).toBe(true);
      expect(hasViolations(await runInvariantChecks(sql))).toBe(false);
    });
  });

  it('M100 = 100 : aucun encaissement (manuel : too_late ; automatique perdu), tous LOST', async () => {
    await withGamesSql(async (sql) => {
      const a = await makePlayer(sql, 5000);
      const b = await makePlayer(sql, 5000);
      const h = await makeHarness();
      await openWith(h, [a, b], (m) => m === 100);
      await h.core.onMessage(user(a), place(1000, 101));
      await h.core.onMessage(user(b), place(1000));
      const started = await startRound(h);
      h.clock.setNow(started + 300);
      const betId = h.core.inspect().bets.find((x) => x.userId === b.id)?.id ?? '';
      await h.core.onMessage(user(b), { v: 1, t: 'cash_out', betId });
      expect(h.transport.of('cashout_rejected', b.id)[0]?.code).toBe('too_late');
      await endRound(h);
      expect(h.core.inspect().bets.map((x) => x.status)).toEqual(['LOST', 'LOST']);
      expect(await balanceOfPlayer(sql, a)).toBe(4000);
    });
  });
});

describe('placement dans la salle', () => {
  it('hors phase de mises : round_closed ; second pari : already_bet ; hors bornes : bet_out_of_range', async () => {
    await withGamesSql(async (sql) => {
      const a = await makePlayer(sql, 50_000);
      const h = await makeHarness();
      await openWith(h, [a]);
      await h.core.onMessage(user(a), place(100));
      expect(h.transport.of('bet_rejected', a.id).at(-1)?.code).toBe('bet_out_of_range');
      await h.core.onMessage(user(a), place(1000));
      await h.core.onMessage(user(a), place(1000));
      expect(h.transport.of('bet_rejected', a.id).at(-1)?.code).toBe('already_bet');
      await startRound(h);
      await h.core.onMessage(user(a), place(1000));
      expect(h.transport.of('bet_rejected', a.id).at(-1)?.code).toBe('round_closed');
      expect(await balanceOfPlayer(sql, a)).toBe(49_000);
    });
  });

  it('clientRef rejoué : même bet_accepted, un seul débit', async () => {
    await withGamesSql(async (sql) => {
      const a = await makePlayer(sql, 5000);
      const h = await makeHarness();
      await openWith(h, [a]);
      const msg = place(1000);
      for (let i = 0; i < 4; i += 1) await h.core.onMessage(user(a), msg);
      const accepted = h.transport.of('bet_accepted', a.id);
      expect(accepted).toHaveLength(4);
      expect(new Set(accepted.map((m) => m.bet.id)).size).toBe(1);
      expect(await balanceOfPlayer(sql, a)).toBe(4000);
    });
  });

  it('session révoquée : socket fermée (4001), rien de débité', async () => {
    await withGamesSql(async (sql) => {
      const a = await makePlayer(sql, 5000);
      const h = await makeHarness();
      await openWith(h, [a]);
      await sql`UPDATE sessions SET revoked_at = now(), revoked_reason = 'logout' WHERE id = ${a.sessionId}`;
      await h.core.onMessage(user(a), place(1000));
      expect(h.transport.closed).toEqual([{ userId: a.id, code: 4001 }]);
      expect(await balanceOfPlayer(sql, a)).toBe(5000);
    });
  });
});

describe('encaissement manuel', () => {
  it('à t ≈ 800 ms : payé au multiplicateur du serveur ; double clic = même réponse, un seul gain', async () => {
    await withGamesSql(async (sql) => {
      const a = await makePlayer(sql, 10_000);
      const h = await makeHarness();
      await openWith(h, [a], (m) => m >= 2000 && m < 100_000);
      await h.core.onMessage(user(a), place(1000));
      const started = await startRound(h);
      const betId = h.core.inspect().bets[0]?.id ?? '';
      h.clock.setNow(started + 800);
      await h.core.onMessage(user(a), { v: 1, t: 'cash_out', betId });
      await h.core.onMessage(user(a), { v: 1, t: 'cash_out', betId });
      const out = h.transport.of('cashed_out', a.id);
      expect(out.length).toBeGreaterThanOrEqual(2);
      const first = out[0];
      expect(first?.m100).toBeGreaterThanOrEqual(m100AtMs(800, 70));
      expect(first?.m100).toBeLessThanOrEqual(m100AtMs(1200, 70));
      expect(first?.payout).toBe(Math.floor(((first?.m100 ?? 0) * 1000) / 100));
      expect(out.every((m) => m.m100 === first?.m100 && m.payout === first.payout)).toBe(true);
      expect(await balanceOfPlayer(sql, a)).toBe(9000 + (first?.payout ?? 0));
      await endRound(h);
      expect(await balanceOfPlayer(sql, a)).toBe(9000 + (first?.payout ?? 0));
      const n = await sql<
        { n: number }[]
      >`SELECT count(*)::int AS n FROM ledger_entries WHERE ref_id = ${betId} AND kind = 'bet_win'`;
      expect(n[0]?.n).toBe(1);
      allValid(h);
    });
  });

  it('trop tard : après la fin du vol, ou au-dessus du résultat → too_late, pari LOST', async () => {
    await withGamesSql(async (sql) => {
      const a = await makePlayer(sql, 5000);
      const h = await makeHarness();
      await openWith(h, [a], (m) => m >= 110 && m <= 130);
      await h.core.onMessage(user(a), place(1000));
      const started = await startRound(h);
      const round = h.core.inspect().round;
      const betId = h.core.inspect().bets[0]?.id ?? '';
      // L'alarme n'a pas encore sonné, mais le temps de vol est dépassé.
      h.clock.setNow(started + (round?.runMs ?? 0) + 50);
      await h.core.onMessage(user(a), { v: 1, t: 'cash_out', betId });
      expect(h.transport.of('cashout_rejected', a.id)[0]?.code).toBe('too_late');
      await endRound(h);
      expect(h.core.inspect().bets[0]?.status).toBe('LOST');
      expect(await balanceOfPlayer(sql, a)).toBe(4000);
    });
  });

  it("pas de cash-out d'un pari qui n'est pas le sien", async () => {
    await withGamesSql(async (sql) => {
      const a = await makePlayer(sql, 5000);
      const b = await makePlayer(sql, 5000);
      const h = await makeHarness();
      await openWith(h, [a, b], (m) => m >= 1000 && m < 100_000);
      await h.core.onMessage(user(a), place(1000));
      const started = await startRound(h);
      h.clock.setNow(started + 500);
      const betId = h.core.inspect().bets[0]?.id ?? '';
      await h.core.onMessage(user(b), { v: 1, t: 'cash_out', betId });
      expect(h.transport.of('cashout_rejected', b.id)[0]?.code).toBe('validation_failed');
      expect(h.transport.of('cashed_out')).toHaveLength(0);
    });
  });

  it("écriture impossible : rien n'est confirmé, même décision rejouée ensuite (un seul paiement)", async () => {
    await withGamesSql(async (sql) => {
      const a = await makePlayer(sql, 10_000);
      const h = await makeHarness();
      await openWith(h, [a], (m) => m >= 2000 && m < 100_000);
      await h.core.onMessage(user(a), place(1000));
      const started = await startRound(h);
      const betId = h.core.inspect().bets[0]?.id ?? '';
      h.clock.setNow(started + 800);
      h.failDb.value = true;
      await h.core.onMessage(user(a), { v: 1, t: 'cash_out', betId });
      expect(h.transport.of('cashed_out')).toHaveLength(0);
      expect(h.transport.of('cashout_rejected')).toHaveLength(0);
      expect(await balanceOfPlayer(sql, a)).toBe(9000);
      const decided = h.core.inspect().bets[0]?.decision;
      expect(decided?.kind).toBe('WON');
      // La base revient : l'alarme rejoue la MÊME décision.
      h.failDb.value = false;
      h.clock.setNow(h.clock.now() + 6000);
      await h.core.tick();
      const out = h.transport.of('cashed_out', a.id);
      expect(out).toHaveLength(1);
      const expected = decided?.kind === 'WON' ? decided : null;
      expect(out[0]).toMatchObject({ m100: expected?.m100, payout: expected?.payout });
      expect(await balanceOfPlayer(sql, a)).toBe(9000 + (expected?.payout ?? 0));
      await endRound(h);
      expect(await balanceOfPlayer(sql, a)).toBe(9000 + (expected?.payout ?? 0));
    });
  });
});

describe('plafonds', () => {
  it('plafond de paiement : encaissé automatiquement à maxPayout, jamais au-delà', async () => {
    await withGamesSql(async (sql) => {
      const a = await makePlayer(sql, 600_000);
      const h = await makeHarness();
      await openWith(h, [a], (m) => m >= 3000 && m < 100_000);
      await h.core.onMessage(user(a), place(500_000));
      await startRound(h);
      await endRound(h);
      const bet = h.core.inspect().bets[0];
      expect(bet).toMatchObject({ status: 'WON', payout: 5_000_000, cashedM100: 1000 });
      expect(await balanceOfPlayer(sql, a)).toBe(100_000 + 5_000_000);
      expect(hasViolations(await runInvariantChecks(sql))).toBe(false);
    });
  });

  it('plafond de manche : les paris sans encaissement automatique sont encaissés au plafond', async () => {
    await withGamesSql(async (sql) => {
      await sql`UPDATE games SET config = config || '{"capM100":200}'::jsonb WHERE slug = 'envol'`;
      try {
        const a = await makePlayer(sql, 5000);
        const b = await makePlayer(sql, 5000);
        const h = await makeHarness();
        await openWith(h, [a, b], (m) => m === 200);
        await h.core.onMessage(user(a), place(1000));
        await h.core.onMessage(user(b), place(1000, 150));
        await startRound(h);
        await endRound(h);
        const bets = h.core.inspect().bets;
        expect(bets.find((x) => x.userId === a.id)).toMatchObject({
          status: 'WON',
          cashedM100: 200,
          payout: 2000,
        });
        expect(bets.find((x) => x.userId === b.id)).toMatchObject({
          status: 'WON',
          cashedM100: 150,
          payout: 1500,
        });
      } finally {
        await sql`UPDATE games SET config = ${sql.json(snapshot.config)} WHERE slug = 'envol'`;
      }
    });
  });
});

describe('coupures, redéploiement, annulation', () => {
  it('coupure en plein vol : état rechargé, horloge avancée → la manche se termine, automatiques réglés, autres perdus, sans double paiement', async () => {
    await withGamesSql(async (sql) => {
      const a = await makePlayer(sql, 5000);
      const b = await makePlayer(sql, 5000);
      const h1 = await makeHarness();
      await openWith(h1, [a, b], (m) => m >= 300 && m < 100_000);
      await h1.core.onMessage(user(a), place(1000, 200));
      await h1.core.onMessage(user(b), place(1000, 100_000));
      await startRound(h1);
      const roundBefore = h1.core.inspect().round;

      // « Redéploiement » : nouvelle instance, même stockage, même horloge.
      const h2 = await makeHarness({ storage: h1.storage, clock: h1.clock });
      h2.transport.users.add(a.id);
      expect(h2.core.inspect().phase).toBe('RUNNING');
      expect(h2.core.needsAlarm).toBe(true);
      await endRound(h2);
      expect(h2.core.inspect().round?.id).toBe(roundBefore?.id);
      const statuses = Object.fromEntries(h2.core.inspect().bets.map((x) => [x.userId, x.status]));
      expect(statuses[a.id]).toBe('WON');
      expect(statuses[b.id]).toBe('LOST');
      expect(await balanceOfPlayer(sql, a)).toBe(4000 + 2000);
      // Une troisième instance (nouvelle coupure) ne repaie rien.
      const h3 = await makeHarness({ storage: h1.storage, clock: h1.clock });
      await h3.core.tick();
      expect(await balanceOfPlayer(sql, a)).toBe(6000);
      expect(hasViolations(await runInvariantChecks(sql))).toBe(false);
    });
  });

  it('pari validé en base mais jamais noté par la salle (coupure après COMMIT) : repris à la fin', async () => {
    await withGamesSql(async (sql) => {
      const a = await makePlayer(sql, 5000);
      const h = await makeHarness();
      await openWith(h, [a], (m) => m >= 300 && m < 100_000);
      await h.core.onMessage(user(a), place(1000, 150));
      // On « perd » la mémoire de la salle sur ce pari.
      await h.storage.deletePrefix('bet:');
      const h2 = await makeHarness({ storage: h.storage, clock: h.clock });
      h2.transport.users.add(a.id);
      expect(h2.core.inspect().bets).toHaveLength(0);
      await startRound(h2);
      await endRound(h2);
      expect(await balanceOfPlayer(sql, a)).toBe(4000 + 1500);
    });
  });

  it('manche annulée en base pendant la phase de mises : aucun pari perdu, remboursement par le cron', async () => {
    await withGamesSql(async (sql) => {
      const a = await makePlayer(sql, 5000);
      const h = await makeHarness();
      await openWith(h, [a]);
      await h.core.onMessage(user(a), place(1000));
      const roundId = h.core.inspect().round?.id ?? '';
      await sql`UPDATE game_rounds SET status = 'CANCELLED' WHERE id = ${roundId}`;
      h.clock.setNow((h.core.inspect().round?.bettingEndsAtMs ?? 0) + 1);
      await h.core.tick();
      // La salle repart sur une nouvelle manche.
      expect(h.core.inspect().round?.id).not.toBe(roundId);
      // La salle a elle-même remboursé les paris de la manche annulée ; le cron n'a plus rien à faire.
      await runGameJobsWith(sql, createLogger('error'));
      expect(await balanceOfPlayer(sql, a)).toBe(5000);
      expect(hasViolations(await runInvariantChecks(sql))).toBe(false);
    });
  });

  it('manche ouverte en base mais inconnue de la salle (état perdu) : annulée et remboursée à la réouverture', async () => {
    await withGamesSql(async (sql) => {
      const a = await makePlayer(sql, 5000);
      const h1 = await makeHarness();
      await openWith(h1, [a]);
      await h1.core.onMessage(user(a), place(1000));
      const lost = h1.core.inspect().round?.id ?? '';
      // Stockage entièrement perdu.
      const h2 = await makeHarness({ storage: new MemoryStorage() });
      h2.transport.users.add(a.id);
      await h2.core.hello(user(a));
      expect(h2.core.inspect().round?.id).not.toBe(lost);
      const st = await sql<{ status: string }[]>`SELECT status FROM game_rounds WHERE id = ${lost}`;
      expect(st[0]?.status).toBe('CANCELLED');
      expect(await balanceOfPlayer(sql, a)).toBe(5000);
    });
  });

  it("base indisponible à l'ouverture : aucune manche sans ligne en base, nouvel essai programmé", async () => {
    const h = await makeHarness();
    h.transport.users.add('00000000-0000-4000-8000-000000000001');
    h.failDb.value = true;
    await h.core.tick();
    expect(h.core.inspect().phase).toBe('IDLE');
    expect(h.core.inspect().retryAtMs).not.toBeNull();
    expect(h.alarms.length).toBeGreaterThan(0);
    h.failDb.value = false;
    h.clock.setNow((h.core.inspect().retryAtMs ?? 0) + 1);
    await h.core.tick();
    expect(h.core.inspect().phase).toBe('BETTING');
  });
});

describe('maintenance et salle vide', () => {
  it('maintenance : la manche en cours se règle, aucune nouvelle manche, les joueurs sont prévenus', async () => {
    await withGamesSql(async (sql) => {
      const a = await makePlayer(sql, 5000);
      const h = await makeHarness();
      await openWith(h, [a], (m) => m >= 300 && m < 100_000);
      await h.core.onMessage(user(a), place(1000, 200));
      await startRound(h);
      await setEnvolStatus(sql, 'maintenance');
      try {
        await endRound(h);
        expect(h.core.inspect().bets[0]?.status).toBe('WON');
        const round = h.core.inspect().round;
        h.clock.setNow((round?.endedAtMs ?? 0) + (round?.config.endedMs ?? 0) + 1);
        await h.core.tick();
        expect(h.core.inspect().phase).toBe('IDLE');
        expect(h.transport.of('error').some((m) => m.code === 'game_unavailable')).toBe(true);
      } finally {
        await setEnvolStatus(sql, 'live');
      }
    });
  });

  it('sans joueur connecté : la salle dort après la manche, aucune manche à vide ; un réveil rouvre', async () => {
    await withGamesSql(async (sql) => {
      const a = await makePlayer(sql, 0);
      const h = await makeHarness();
      await openWith(h, [a]);
      await startRound(h);
      await endRound(h);
      h.transport.users.clear();
      const round = h.core.inspect().round;
      h.clock.setNow((round?.endedAtMs ?? 0) + (round?.config.endedMs ?? 0) + 1);
      const rounds = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM game_rounds`;
      await h.core.tick();
      expect(h.core.inspect().phase).toBe('ENDED');
      const after = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM game_rounds`;
      expect(after[0]?.n).toBe(rounds[0]?.n);
      h.transport.users.add(a.id);
      await h.core.hello(user(a));
      expect(h.core.inspect().phase).toBe('BETTING');
    });
  });
});

describe('courbe', () => {
  it('runMs et m100AtMs sont cohérents : la courbe atteint le résultat à la fin du vol', () => {
    for (const m of [101, 133, 250, 1000, 100_000]) {
      const run = runMsFor(m, 70);
      expect(m100AtMs(run, 70)).toBeGreaterThanOrEqual(m);
    }
  });
});
