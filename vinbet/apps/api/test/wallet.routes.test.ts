import { Hono } from 'hono';
import * as v from 'valibot';
import { beforeEach, describe, expect, it } from 'vitest';
import { Wallet, WalletTransactionsResponse } from '@vinbet/shared/schemas';
import { handleError } from '../src/app.ts';
import type { HonoEnv } from '../src/env.ts';
import { LedgerError, toAppError } from '../src/modules/wallet/errors.ts';
import {
  betStakeEntry,
  depositEntry,
  withdrawalHoldEntry,
  withdrawalSettleEntry,
} from '../src/modules/wallet/operations.ts';
import { getSystemAccounts, getUserAccounts } from '../src/modules/wallet/accounts.ts';
import { postEntry, type EntryInput } from '../src/modules/wallet/post-entry.ts';
import { BF_PHONE, errorCode, get, patch, resetDb, signIn, testEnv, withSql } from './helpers.ts';
import { uid } from './ledger-helpers.ts';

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

/** Poste des écritures pour cet utilisateur, comme le ferait une route d'un lot ultérieur. */
async function postFor(
  userId: string,
  build: (ctx: Parameters<typeof depositEntry>[0]) => EntryInput[],
) {
  await withSql(async (sql) => {
    const ctx = { user: await getUserAccounts(sql, userId), system: await getSystemAccounts(sql) };
    for (const entry of build(ctx)) await sql.begin((tx) => postEntry(tx, entry));
  });
}

describe('GET /api/wallet (critères 15 à 17, 22)', () => {
  it('utilisateur neuf : 0 / 0, XOF, no-store, X-Request-Id, aucun ETag', async () => {
    const { cookie } = await activeUser();
    const res = await get('/api/wallet', { cookie });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('x-request-id')).toBeTruthy();
    expect(res.headers.get('etag')).toBeNull();
    const body = await res.json<unknown>();
    expect(v.safeParse(Wallet, body).success).toBe(true);
    expect(body).toMatchObject({ currency: 'XOF', available: 0, onHold: 0 });
    expect(Object.keys(body as object).sort()).toEqual(['asOf', 'available', 'currency', 'onHold']);
  });

  it('dépôt 5 000 puis blocage 3 000 : available 2 000, onHold 3 000 (entiers)', async () => {
    const { cookie, userId } = await activeUser();
    await postFor(userId, (ctx) => [
      depositEntry(ctx, uid(), 5000),
      withdrawalHoldEntry(ctx, uid(), 3000),
    ]);
    const body = await (
      await get('/api/wallet', { cookie })
    ).json<{ available: number; onHold: number }>();
    expect(body.available).toBe(2000);
    expect(body.onHold).toBe(3000);
    expect(Number.isInteger(body.available) && Number.isInteger(body.onHold)).toBe(true);
  });

  it('sans session : 401 ; PENDING_PROFILE : 403 profile_incomplete (les deux routes)', async () => {
    const pending = await signIn('70123457');
    for (const path of ['/api/wallet', '/api/wallet/transactions']) {
      const anon = await get(path);
      expect(anon.status).toBe(401);
      expect(await errorCode(anon)).toBe('unauthenticated');
      const res = await get(path, { cookie: pending.cookie });
      expect(res.status).toBe(403);
      expect(await errorCode(res)).toBe('profile_incomplete');
    }
  });

  it('un identifiant passé en paramètre est sans effet : seul le portefeuille de la session est lu', async () => {
    const a = await activeUser();
    const b = await activeUser('70123458');
    await postFor(a.userId, (ctx) => [depositEntry(ctx, uid(), 9000)]);
    const res = await get(`/api/wallet?userId=${a.userId}&accountId=${a.userId}`, {
      cookie: b.cookie,
    });
    expect(await res.json()).toMatchObject({ available: 0 });
  });
});

describe('GET /api/wallet/transactions (critères 18 à 21)', () => {
  it('25 écritures : pages de 10, 10 puis 5, du plus récent au plus ancien, sans doublon ni trou ; une écriture ajoutée entre deux pages ne décale rien', async () => {
    const { cookie, userId } = await activeUser();
    const ids: number[] = [];
    await postFor(userId, (ctx) =>
      Array.from({ length: 25 }, (_, i) => {
        ids.push(i + 1);
        return depositEntry(ctx, uid(), i + 1);
      }),
    );
    const page1 = await (
      await get('/api/wallet/transactions?limit=10', { cookie })
    ).json<WalletTransactionsResponse>();
    expect(v.safeParse(WalletTransactionsResponse, page1).success).toBe(true);
    expect(page1.items.map((t) => t.amount)).toEqual([25, 24, 23, 22, 21, 20, 19, 18, 17, 16]);
    expect(page1.nextCursor).not.toBeNull();

    // une écriture arrive entre la page 1 et la page 2
    await postFor(userId, (ctx) => [depositEntry(ctx, uid(), 999)]);

    const page2 = await (
      await get(`/api/wallet/transactions?limit=10&cursor=${page1.nextCursor}`, { cookie })
    ).json<WalletTransactionsResponse>();
    expect(page2.items.map((t) => t.amount)).toEqual([15, 14, 13, 12, 11, 10, 9, 8, 7, 6]);
    const page3 = await (
      await get(`/api/wallet/transactions?limit=10&cursor=${page2.nextCursor}`, { cookie })
    ).json<WalletTransactionsResponse>();
    expect(page3.items.map((t) => t.amount)).toEqual([5, 4, 3, 2, 1]);
    expect(page3.nextCursor).toBeNull();
    const all = [...page1.items, ...page2.items, ...page3.items];
    expect(new Set(all.map((t) => t.id)).size).toBe(25);
  });

  it('limit par défaut 20 ; paramètres invalides : 400 validation_failed', async () => {
    const { cookie, userId } = await activeUser();
    await postFor(userId, (ctx) => Array.from({ length: 21 }, () => depositEntry(ctx, uid(), 10)));
    const first = await (
      await get('/api/wallet/transactions', { cookie })
    ).json<WalletTransactionsResponse>();
    expect(first.items).toHaveLength(20);
    expect(first.nextCursor).not.toBeNull();

    const bad = [
      'limit=0',
      'limit=51',
      'limit=abc',
      'limit=-1',
      `cursor=${'a'.repeat(65)}`,
      'cursor=a;b',
      'cursor=!!!!',
      'cursor=MA', // décodé : « 0 »
    ];
    for (const q of bad) {
      const res = await get(`/api/wallet/transactions?${q}`, { cookie });
      expect(res.status, q).toBe(400);
      expect(await errorCode(res), q).toBe('validation_failed');
    }
  });

  it('chaque utilisateur ne voit que les siennes ; le curseur d’un autre ne révèle rien', async () => {
    const a = await activeUser();
    const b = await activeUser('70123458');
    await postFor(a.userId, (ctx) => [
      depositEntry(ctx, uid(), 111),
      depositEntry(ctx, uid(), 222),
    ]);
    await postFor(b.userId, (ctx) => [depositEntry(ctx, uid(), 333)]);
    const ra = await (
      await get('/api/wallet/transactions?limit=1', { cookie: a.cookie })
    ).json<WalletTransactionsResponse>();
    expect(ra.items.map((t) => t.amount)).toEqual([222]);
    const rb = await (
      await get(`/api/wallet/transactions?cursor=${ra.nextCursor}`, { cookie: b.cookie })
    ).json<WalletTransactionsResponse>();
    // le rang 2 de A n'existe pas pour B : B ne voit que ses propres écritures (ici, aucune avant le rang 2)
    expect(rb.items.map((t) => t.amount)).toEqual([333]);
  });

  it('règlement de retrait absent ; signes ; balanceAfter du premier élément = available', async () => {
    const { cookie, userId } = await activeUser();
    const w = uid();
    await postFor(userId, (ctx) => [
      depositEntry(ctx, uid(), 10_000),
      betStakeEntry(ctx, uid(), 1000),
      withdrawalHoldEntry(ctx, w, 3000),
      withdrawalSettleEntry(ctx, w, 3000),
    ]);
    const list = await (
      await get('/api/wallet/transactions', { cookie })
    ).json<WalletTransactionsResponse>();
    expect(list.items.map((t) => [t.kind, t.amount])).toEqual([
      ['withdrawal_hold', -3000],
      ['bet_stake', -1000],
      ['deposit', 10_000],
    ]);
    const wallet = await (await get('/api/wallet', { cookie })).json<{ available: number }>();
    expect(list.items[0]?.balanceAfter).toBe(wallet.available);
    expect(list.items.every((t) => t.createdAt.endsWith('Z'))).toBe(true);
    // aucune référence interne ni identifiant de compte
    expect(Object.keys(list.items[0] ?? {}).sort()).toEqual([
      'amount',
      'balanceAfter',
      'createdAt',
      'id',
      'kind',
    ]);
  });
});

describe('erreurs du grand livre (critère 23)', () => {
  it('insufficient_funds → 422, idempotency_conflict → 409, invalid_entry → 500 générique', async () => {
    const t = new Hono<HonoEnv>();
    t.get('/funds', () => {
      throw new LedgerError('insufficient_funds');
    });
    t.get('/conflict', () => {
      throw new LedgerError('idempotency_conflict');
    });
    t.get('/invalid', () => {
      throw new LedgerError('invalid_entry', 'amount');
    });
    t.onError(handleError);
    const env = testEnv();
    const call = (path: string) =>
      t.request(path, {}, env, { waitUntil: () => undefined } as unknown as ExecutionContext);

    const funds = await call('/funds');
    expect(funds.status).toBe(422);
    expect(await errorCode(funds)).toBe('insufficient_funds');
    const conflict = await call('/conflict');
    expect(conflict.status).toBe(409);
    expect(await errorCode(conflict)).toBe('idempotency_conflict');
    const invalid = await call('/invalid');
    expect(invalid.status).toBe(500);
    expect(await errorCode(invalid)).toBe('internal_error');
    expect(JSON.stringify(await invalid.json())).not.toMatch(/amount|ledger/);
    expect(toAppError(new LedgerError('invalid_entry'))).toBeNull();
  });
});
