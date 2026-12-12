import { env } from 'cloudflare:workers';
import { vi } from 'vitest';
import { createFakeSaspay, type FakeSaspay } from '../../../tools/fake-saspay/src/core.ts';
import type { Env, WebhookQueueMessage } from '../src/env.ts';
import { setSaspayClientFactoryForTests } from '../src/modules/deposits/client.ts';
import { processWebhookMessage } from '../src/modules/deposits/consumer.ts';
import { resetDepositOptionsCache } from '../src/modules/deposits/options.ts';
import { createSaspayClient } from '../src/providers/saspay/client.ts';
import { BF_PHONE, call, patch, post, signIn, testEnv, withSql } from './helpers.ts';

export const FAKE_BASE_URL = 'http://localhost:8788/api/v1';
export const FAKE_KEY = 'sk_test_fake_local_only';

/** File de webhooks en mémoire : les tests exécutent le consommateur eux-mêmes (déterminisme). */
export class CapturedQueue {
  readonly messages: WebhookQueueMessage[] = [];
  failing = false;

  send(message: WebhookQueueMessage): Promise<void> {
    if (this.failing) return Promise.reject(new Error('file indisponible'));
    this.messages.push(message);
    return Promise.resolve();
  }
}

export interface Harness {
  readonly fake: FakeSaspay;
  readonly queue: CapturedQueue;
  /** Environnement de test relié à la file capturée. */
  readonly env: Env;
  /** Exécute le consommateur sur tous les messages en file ; renvoie le nombre traité. */
  drain(): Promise<number>;
  dispose(): void;
}

export interface HarnessOptions {
  readonly envelope?: 'flat' | 'wrapped';
  readonly publicBaseUrl?: string;
  readonly writeTimeoutMs?: number;
  /** Durée d'une réponse « qui ne vient jamais » du faux SasPay (ms, défaut 5 000). */
  readonly timeoutHangMs?: number;
}

/** Branche le faux SasPay (en processus) sur l'adaptateur réel et sur la route de webhook. */
export function installFake(options: HarnessOptions = {}): Harness {
  const queue = new CapturedQueue();
  const testEnvironment = testEnv({
    WEBHOOK_QUEUE: queue as unknown as NonNullable<Env['WEBHOOK_QUEUE']>,
  });
  const fake = createFakeSaspay({
    apiKey: FAKE_KEY,
    webhookSecret: (env as unknown as Env).SASPAY_WEBHOOK_SECRET ?? '',
    envelope: options.envelope ?? 'flat',
    ...(options.publicBaseUrl === undefined ? {} : { publicBaseUrl: options.publicBaseUrl }),
    timeoutHangMs: options.timeoutHangMs ?? 5_000,
    deliver: async (request) => {
      const headers: Record<string, string> = { 'cf-connecting-ip': '203.0.113.10' };
      request.headers.forEach((value, key) => {
        headers[key] = value;
      });
      return call(
        '/api/webhooks/saspay',
        { method: 'POST', headers, body: await request.text() },
        { WEBHOOK_QUEUE: queue as unknown as NonNullable<Env['WEBHOOK_QUEUE']> },
      );
    },
  });
  setSaspayClientFactoryForTests((_env, log) =>
    createSaspayClient(
      {
        baseUrl: FAKE_BASE_URL,
        apiKey: FAKE_KEY,
        writeTimeoutMs: options.writeTimeoutMs ?? 2_000,
        readTimeoutMs: 2_000,
        fetch: (input, init) => fake.handle(new Request(input, init)),
      },
      log,
    ),
  );
  resetDepositOptionsCache();
  return {
    fake,
    queue,
    env: testEnvironment,
    async drain() {
      let processed = 0;
      while (queue.messages.length > 0) {
        const message = queue.messages.shift();
        if (message === undefined) break;
        await processWebhookMessage(testEnvironment, message, 1);
        processed += 1;
      }
      return processed;
    },
    dispose() {
      setSaspayClientFactoryForTests(null);
      resetDepositOptionsCache();
    },
  };
}

let seq = 0;
function digits(n: number): string {
  seq += 1;
  return String((Math.floor(Math.random() * 10 ** n) + seq) % 10 ** n).padStart(n, '0');
}

/**
 * Numéro mobile national valide, unique, dont le DERNIER chiffre pilote le faux SasPay
 * (`0` succès, `1`/`2` échec, `9` en attente). Chaque dépôt utilise le sien : la limite
 * « 5 dépôts/h par numéro débité » compte aussi les dépôts des autres tests (la table est en ajout seul).
 */
export function payerPhone(lastDigit: number, country: 'BF' | 'CI' | 'SN' | 'NE' = 'BF'): string {
  switch (country) {
    case 'BF':
      return `70${digits(5)}${String(lastDigit)}`;
    case 'SN':
      return `77${digits(6)}${String(lastDigit)}`;
    case 'CI':
      return `07${digits(7)}${String(lastDigit)}`;
    case 'NE':
      return `93${digits(5)}${String(lastDigit)}`;
  }
}

export async function activeUser(
  country: 'BF' | 'CI' | 'SN' | 'NE' = 'BF',
  phone: string = country === 'BF' ? BF_PHONE : payerPhone(5, country),
) {
  const session = await signIn(phone, country);
  const res = await patch(
    '/api/me',
    { firstName: 'Awa', lastName: 'Traoré' },
    { cookie: session.cookie },
  );
  if (res.status !== 200) throw new Error(`PATCH /api/me a répondu ${String(res.status)}`);
  return session;
}

export interface DepositBody {
  amount?: number;
  network?: string;
  phone: string;
  otp?: string;
}

export function createDepositRequest(
  cookie: string,
  body: unknown,
  options: { key?: string; harness?: Harness; ip?: string } = {},
) {
  return post('/api/deposits', body, {
    cookie,
    ...(options.ip === undefined ? {} : { ip: options.ip }),
    headers: { 'Idempotency-Key': options.key ?? crypto.randomUUID() },
    ...(options.harness === undefined
      ? {}
      : {
          overrides: {
            WEBHOOK_QUEUE: options.harness.queue as unknown as NonNullable<Env['WEBHOOK_QUEUE']>,
          },
        }),
  });
}

/** Rend le dépôt plus ancien (la colonne `created_at` est immuable : on suspend le garde, dans UNE transaction). */
export async function ageDeposit(depositId: string, seconds: number): Promise<void> {
  await withSql((sql) =>
    sql.begin(async (tx) => {
      await tx`ALTER TABLE deposits DISABLE TRIGGER deposits_guard_row`;
      await tx`UPDATE deposits SET created_at = created_at - make_interval(secs => ${seconds}) WHERE id = ${depositId}`;
      await tx`ALTER TABLE deposits ENABLE TRIGGER deposits_guard_row`;
    }),
  );
}

/** Dépôts encore ouverts d'un test précédent : on les clôt pour que les crons n'y touchent plus. */
export async function closeLeftoverDeposits(): Promise<void> {
  await withSql(async (sql) => {
    await sql`UPDATE deposits SET status = 'FAILED', reason = 'provider_failed' WHERE status IN ('INITIATING', 'PENDING')`;
    await sql`UPDATE deposits SET status = 'REVIEW', reason = 'amount_mismatch' WHERE status = 'EXPIRED'`;
  });
}

export interface DepositRowForTest {
  id: string;
  status: string;
  reason: string | null;
  saspay_payment_id: string | null;
  amount: number;
}

export async function depositRow(id: string): Promise<DepositRowForTest> {
  return withSql(async (sql) => {
    const rows = await sql<DepositRowForTest[]>`
      SELECT id, status, reason, saspay_payment_id, amount FROM deposits WHERE id = ${id}`;
    const row = rows[0];
    if (!row) throw new Error('dépôt introuvable');
    return row;
  });
}

export async function creditEntries(depositId: string): Promise<number> {
  return withSql(async (sql) => {
    const rows = await sql<{ n: number }[]>`
      SELECT count(*)::int AS n FROM ledger_entries WHERE idempotency_key = ${`deposit:${depositId}:credit`}`;
    return rows[0]?.n ?? 0;
  });
}

/** Capture les lignes de journal (console) le temps d'un test : on y vérifie qu'aucun secret n'a fuité. */
export function captureLogs(): { readonly lines: string[]; restore(): void } {
  const lines: string[] = [];
  const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((method) =>
    vi.spyOn(console, method).mockImplementation((line: unknown) => {
      lines.push(typeof line === 'string' ? line : JSON.stringify(line));
    }),
  );
  return {
    lines,
    restore() {
      for (const spy of spies) spy.mockRestore();
    },
  };
}
