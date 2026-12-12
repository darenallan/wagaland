import { env } from 'cloudflare:workers';
import { createFakeRelay, type FakeRelay } from '../../../tools/fake-saspay/src/relay.ts';
import { FAKE_DEFAULT_PAYOUT_KEY } from '../../../tools/fake-saspay/src/core.ts';
import type { Env, PayoutQueueMessage } from '../src/env.ts';
import { runWithdrawalJobs } from '../src/jobs/withdrawals.ts';
import { approveWithdrawal } from '../src/modules/withdrawals/admin.ts';
import { settleWithdrawal } from '../src/modules/withdrawals/settle.ts';
import { relayClientFor } from '../src/modules/withdrawals/relay.ts';
import { createLogger } from '../src/lib/logger.ts';
import { processPayoutMessage } from '../src/modules/withdrawals/consumer.ts';
import { setPayoutRelayClientFactoryForTests } from '../src/modules/withdrawals/relay.ts';
import { createPayoutRelayClient } from '../src/providers/payout-relay/index.ts';
import { lastFakeSms } from '../src/providers/sms/fake.ts';
import { depositEntry } from '../src/modules/wallet/operations.ts';
import { getSystemAccounts, getUserAccounts } from '../src/modules/wallet/accounts.ts';
import { postEntry } from '../src/modules/wallet/post-entry.ts';
import { installFake, payerPhone, type Harness, type HarnessOptions } from './deposit-helpers.ts';
import { ageChallenges, post, withSql, get } from './helpers.ts';
import { withLedgerSql } from './ledger-helpers.ts';

export const RELAY_URL = 'http://localhost:8788/relay';

/** File des ordres de payout en mémoire : les tests exécutent le consommateur eux-mêmes (déterminisme). */
export class CapturedPayoutQueue {
  readonly messages: PayoutQueueMessage[] = [];
  failing = false;

  send(message: PayoutQueueMessage): Promise<void> {
    if (this.failing) return Promise.reject(new Error('file indisponible'));
    this.messages.push(message);
    return Promise.resolve();
  }
}

export interface WithdrawalHarness extends Harness {
  readonly relay: FakeRelay;
  readonly payoutQueue: CapturedPayoutQueue;
  /** Environnement relié aux deux files capturées. */
  readonly wenv: Env;
  /**
   * Exécute le consommateur sur les ordres en file. `retry` ⇒ le message est remis en file (comme Cloudflare) avec
   * `attempt + 1` ; `rounds` borne les rondes (1 = un seul passage).
   */
  drainPayouts(rounds?: number): Promise<{ acked: number; retried: number }>;
}

export function installWithdrawalHarness(options: HarnessOptions = {}): WithdrawalHarness {
  const h = installFake({ timeoutHangMs: 150, ...options });
  const payoutQueue = new CapturedPayoutQueue();
  const wenv: Env = {
    ...h.env,
    PAYOUT_QUEUE: payoutQueue as unknown as NonNullable<Env['PAYOUT_QUEUE']>,
  };
  const e = env as unknown as Env;
  const relay = createFakeRelay({
    hmacKey: e.PAYOUT_ORDER_HMAC_KEY ?? '',
    payoutApiKey: FAKE_DEFAULT_PAYOUT_KEY,
    saspay: (request) => h.fake.handle(request),
    saspayBase: 'http://localhost:8788/api/v1',
    access: {
      clientId: e.PAYOUT_RELAY_ACCESS_CLIENT_ID ?? '',
      clientSecret: e.PAYOUT_RELAY_ACCESS_CLIENT_SECRET ?? '',
    },
  });
  setPayoutRelayClientFactoryForTests((environment, log) =>
    createPayoutRelayClient(
      {
        baseUrl: RELAY_URL,
        hmacKey: environment.PAYOUT_ORDER_HMAC_KEY ?? '',
        accessClientId: environment.PAYOUT_RELAY_ACCESS_CLIENT_ID ?? '',
        accessClientSecret: environment.PAYOUT_RELAY_ACCESS_CLIENT_SECRET ?? '',
        sendTimeoutMs: 3_000,
        verifyTimeoutMs: 3_000,
        fetch: (input, init) => relay.handle(new Request(input, init)),
      },
      log,
    ),
  );
  return {
    ...h,
    env: wenv,
    wenv,
    relay,
    payoutQueue,
    async drainPayouts(rounds = 1) {
      let acked = 0;
      let retried = 0;
      const attempts = new Map<string, number>();
      for (let round = 0; round < rounds; round += 1) {
        const batch = payoutQueue.messages.splice(0);
        if (batch.length === 0) break;
        for (const message of batch) {
          const attempt = (attempts.get(message.withdrawalId) ?? 0) + 1;
          attempts.set(message.withdrawalId, attempt);
          const outcome = await processPayoutMessage(wenv, message, attempt);
          if (outcome.action === 'retry') {
            retried += 1;
            payoutQueue.messages.push(message);
          } else {
            acked += 1;
          }
        }
      }
      return { acked, retried };
    },
    dispose() {
      setPayoutRelayClientFactoryForTests(null);
      h.dispose();
    },
  };
}

/** Crédite le portefeuille d'un joueur par la voie normale du grand livre (écriture de dépôt). */
export async function fund(userId: string, amount: number): Promise<void> {
  await withLedgerSql(async (sql) => {
    await sql.begin(async (tx) => {
      const ctx = { user: await getUserAccounts(tx, userId), system: await getSystemAccounts(tx) };
      await postEntry(tx, depositEntry(ctx, crypto.randomUUID(), amount));
    });
  });
}

export async function balancesOf(userId: string): Promise<{ cash: number; hold: number }> {
  return withSql(async (sql) => {
    const rows = await sql<{ kind: string; balance: number }[]>`
      SELECT kind, balance FROM ledger_accounts WHERE user_id = ${userId}`;
    return {
      cash: rows.find((r) => r.kind === 'user_cash')?.balance ?? 0,
      hold: rows.find((r) => r.kind === 'user_withdraw_hold')?.balance ?? 0,
    };
  });
}

export interface WithdrawalRowForTest {
  id: string;
  status: string;
  approval: string | null;
  approved_by: string | null;
  reason: string | null;
  anomaly: string | null;
  attempts: number;
  saspay_payout_id: string | null;
  net_amount: number | null;
  fee_amount: number | null;
  amount: number;
  enqueued_at: Date | null;
}

export async function withdrawalRow(id: string): Promise<WithdrawalRowForTest> {
  return withSql(async (sql) => {
    const rows = await sql<WithdrawalRowForTest[]>`
      SELECT id, status, approval, approved_by, reason, anomaly, attempts, saspay_payout_id, net_amount,
             fee_amount, amount, enqueued_at
        FROM withdrawals WHERE id = ${id}`;
    const row = rows[0];
    if (!row) throw new Error('retrait introuvable');
    return row;
  });
}

export async function ledgerCount(
  withdrawalId: string,
  kind: 'hold' | 'settle' | 'release',
): Promise<number> {
  return withSql(async (sql) => {
    const rows = await sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM ledger_entries
       WHERE idempotency_key = ${`withdrawal:${withdrawalId}:${kind}`}`;
    return rows[0]?.n ?? 0;
  });
}

/** Retraits encore ouverts d'un test précédent : on les clôt pour que les crons n'y touchent plus. */
export async function closeLeftoverWithdrawals(): Promise<void> {
  await withSql(async (sql) => {
    // APPROVED → SENDING → REVIEW (transitions permises) ; les HELD ne sont touchés par aucun cron.
    await sql`UPDATE withdrawals SET status = 'SENDING' WHERE status = 'APPROVED'`;
    await sql`
      UPDATE withdrawals SET status = 'REVIEW', reason = 'stuck_unknown'
       WHERE status IN ('SENDING', 'UNKNOWN', 'PENDING')`;
  });
}

export interface StartedWithdrawal {
  readonly challengeId: string;
  readonly code: string;
  readonly res: Response;
}

/** Utilisateur actif dont le numéro national se termine par `lastDigit` (le chiffre magique du faux SasPay). */
export function magicPhone(lastDigit: number): string {
  return payerPhone(lastDigit, 'BF');
}

export function e164(national: string, calling = '226'): string {
  return `+${calling}${national}`;
}

/** `POST /api/withdrawals/otp`, puis lecture du code dans le faux SMS (numéro du compte). */
export async function startWithdrawalCode(
  cookie: string,
  phone: string,
  body: { amount: number; network: string },
  options: { ip?: string; harness?: WithdrawalHarness; age?: boolean } = {},
): Promise<StartedWithdrawal> {
  if (options.age !== false) await ageChallenges(7200); // les délais progressifs (60 s…) sont franchis
  const res = await post('/api/withdrawals/otp', body, {
    cookie,
    ...(options.ip === undefined ? {} : { ip: options.ip }),
    ...(options.harness === undefined
      ? {}
      : { overrides: { PAYOUT_QUEUE: options.harness.payoutQueue as never } }),
  });
  if (res.status !== 200) return { res, challengeId: '', code: '' };
  const json = await res.clone().json<{ challengeId: string }>();
  const sms = lastFakeSms(e164(phone));
  const code = /([0-9]{6})/.exec(sms?.text ?? '')?.[1] ?? '';
  return { res, challengeId: json.challengeId, code };
}

export async function createWithdrawalRequest(
  cookie: string,
  body: unknown,
  options: {
    key?: string;
    harness?: WithdrawalHarness;
    ip?: string;
    overrides?: Partial<Env>;
  } = {},
) {
  return await post('/api/withdrawals', body, {
    cookie,
    ...(options.ip === undefined ? {} : { ip: options.ip }),
    headers: { 'Idempotency-Key': options.key ?? crypto.randomUUID() },
    overrides: {
      ...(options.harness === undefined
        ? {}
        : {
            PAYOUT_QUEUE: options.harness.payoutQueue as unknown as NonNullable<
              Env['PAYOUT_QUEUE']
            >,
          }),
      ...options.overrides,
    },
  });
}

/** Demande de code puis création : le parcours complet du joueur. */
export async function requestWithdrawal(
  cookie: string,
  phone: string,
  harness: WithdrawalHarness,
  body: { amount: number; network: string },
  options: { key?: string } = {},
): Promise<{ res: Response; id: string | null }> {
  const started = await startWithdrawalCode(cookie, phone, body, { harness });
  if (started.res.status !== 200) return { res: started.res, id: null };
  const res = await createWithdrawalRequest(
    cookie,
    { ...body, challengeId: started.challengeId, code: started.code },
    { harness, ...(options.key === undefined ? {} : { key: options.key }) },
  );
  const id =
    res.status === 201 || res.status === 200 ? (await res.clone().json<{ id: string }>()).id : null;
  return { res, id };
}

export { get };

/** `settleWithdrawal` sur un retrait, avec le faux relais du harnais. */
export async function settleNow(h: WithdrawalHarness, id: string, force = true) {
  return withSql((sql) => {
    const log = createLogger('error');
    return settleWithdrawal({ sql, env: h.wenv, log, relay: relayClientFor(h.wenv, log) }, id, {
      force,
    });
  });
}

/**
 * Mène un retrait jusqu'au bout : approbation manuelle si besoin, cron (mise en file), consommateur, vérification.
 * Renvoie le statut final (`PAID` pour un numéro en `…0`).
 */
export async function finishWithdrawal(h: WithdrawalHarness, id: string): Promise<string> {
  const before = await withdrawalRow(id);
  if (before.status === 'HELD') await withSql((sql) => approveWithdrawal(sql, id, 'test-admin'));
  await runWithdrawalJobs(h.wenv);
  await h.drainPayouts();
  await settleNow(h, id);
  return (await withdrawalRow(id)).status;
}

/** Vieillit un retrait (le garde `withdrawals_guard_row` est suspendu dans UNE transaction, comme `ageDeposit`). */
export async function ageWithdrawal(
  id: string,
  minutes: {
    approved?: number;
    lastAttempt?: number;
    updated?: number;
    enqueued?: number;
    verified?: number;
  },
): Promise<void> {
  await withSql((sql) =>
    sql.begin(async (tx) => {
      await tx`ALTER TABLE withdrawals DISABLE TRIGGER withdrawals_guard_row`;
      if (minutes.approved !== undefined)
        await tx`UPDATE withdrawals SET approved_at = approved_at - make_interval(mins => ${minutes.approved}) WHERE id = ${id}`;
      if (minutes.lastAttempt !== undefined)
        await tx`UPDATE withdrawals SET last_attempt_at = now() - make_interval(mins => ${minutes.lastAttempt}) WHERE id = ${id}`;
      if (minutes.updated !== undefined)
        await tx`UPDATE withdrawals SET updated_at = now() - make_interval(mins => ${minutes.updated}) WHERE id = ${id}`;
      if (minutes.enqueued !== undefined)
        await tx`UPDATE withdrawals SET enqueued_at = now() - make_interval(mins => ${minutes.enqueued}) WHERE id = ${id}`;
      if (minutes.verified !== undefined)
        await tx`UPDATE withdrawals SET last_verified_at = now() - make_interval(mins => ${minutes.verified}) WHERE id = ${id}`;
      await tx`ALTER TABLE withdrawals ENABLE TRIGGER withdrawals_guard_row`;
    }),
  );
}
