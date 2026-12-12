import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker from '../src/index.ts';
import { setSaspayClientFactoryForTests } from '../src/modules/deposits/client.ts';
import { resetDb, withSql } from './helpers.ts';
import {
  activeUser,
  ageDeposit,
  captureLogs,
  closeLeftoverDeposits,
  createDepositRequest,
  creditEntries,
  depositRow,
  installFake,
  payerPhone,
  type Harness,
} from './deposit-helpers.ts';

let h: Harness;
beforeEach(async () => {
  await resetDb();
  await closeLeftoverDeposits();
  h = installFake();
});
afterEach(() => {
  h.dispose();
});

function message(body: unknown, attempts = 1) {
  return {
    id: crypto.randomUUID(),
    timestamp: new Date(),
    body,
    attempts,
    ack: vi.fn(),
    retry: vi.fn(),
  };
}

async function open(cookie: string, lastDigit: number) {
  const res = await createDepositRequest(
    cookie,
    { amount: 5000, network: 'moov_bf', phone: payerPhone(lastDigit) },
    { harness: h },
  );
  const dep = await res.json<{ id: string }>();
  return {
    id: dep.id,
    paymentId: h.fake.control.payments().find((p) => p.depositId === dep.id)?.id ?? '',
  };
}

describe('queue() : consommateur des webhooks', () => {
  it('acquitte un message traité et crédite le dépôt', async () => {
    const { cookie } = await activeUser();
    const dep = await open(cookie, 0);
    await h.fake.control.sendWebhook({ paymentId: dep.paymentId });
    const msg = message(h.queue.messages.shift());
    await worker.queue(
      { queue: 'vinbet-saspay-webhooks', messages: [msg] } as unknown as MessageBatch,
      h.env,
    );
    expect(msg.ack).toHaveBeenCalledOnce();
    expect(msg.retry).not.toHaveBeenCalled();
    expect(await creditEntries(dep.id)).toBe(1);
  });

  it('un message déjà traité est acquitté sans second crédit (idempotence)', async () => {
    const { cookie } = await activeUser();
    const dep = await open(cookie, 0);
    await h.fake.control.sendWebhook({ paymentId: dep.paymentId });
    const body = h.queue.messages.shift();
    const messages = [message(body), message(body, 2)];
    await worker.queue({ queue: 'q', messages } as unknown as MessageBatch, h.env);
    for (const m of messages) expect(m.ack).toHaveBeenCalledOnce();
    expect(await creditEntries(dep.id)).toBe(1);
  });

  it('paiement inconnu : nouvel essai avec délai 10 s × tentative', async () => {
    await h.fake.control.sendWebhook({
      paymentId: crypto.randomUUID(),
      event: 'transaction.success',
    });
    const msg = message(h.queue.messages.shift(), 3);
    await worker.queue({ queue: 'q', messages: [msg] } as unknown as MessageBatch, h.env);
    expect(msg.retry).toHaveBeenCalledWith({ delaySeconds: 30 });
    expect(msg.ack).not.toHaveBeenCalled();
  });

  it('SasPay en panne : nouvel essai, aucun crédit', async () => {
    const { cookie } = await activeUser();
    const dep = await open(cookie, 0);
    await h.fake.control.sendWebhook({ paymentId: dep.paymentId });
    const msg = message(h.queue.messages.shift());
    h.fake.control.failNext('500', 1);
    await worker.queue({ queue: 'q', messages: [msg] } as unknown as MessageBatch, h.env);
    expect(msg.retry).toHaveBeenCalledOnce();
    expect((await depositRow(dep.id)).status).toBe('PENDING');
  });

  it('message mal formé : acquitté (inutile de le rejouer)', async () => {
    const msg = message({ nimporte: 'quoi' });
    await worker.queue({ queue: 'q', messages: [msg] } as unknown as MessageBatch, h.env);
    expect(msg.ack).toHaveBeenCalledOnce();
  });
});

describe('scheduled() : crons', () => {
  async function runCron(cron: string) {
    const pending: Promise<unknown>[] = [];
    worker.scheduled(
      {
        cron,
        scheduledTime: Date.now(),
        type: 'scheduled',
        noRetry: () => undefined,
      } as unknown as ScheduledController,
      h.env,
      {
        waitUntil: (p: Promise<unknown>) => void pending.push(p),
        passThroughOnException: () => undefined,
      } as unknown as ExecutionContext,
    );
    await Promise.all(pending);
  }

  it('*/5 : réconcilie les dépôts (webhook perdu)', async () => {
    const { cookie } = await activeUser();
    h.fake.control.silence(true);
    const dep = await open(cookie, 0);
    await ageDeposit(dep.id, 4 * 60);
    await runCron('*/5 * * * *');
    expect((await depositRow(dep.id)).status).toBe('CREDITED');
  });

  it('0 3 * * * : rapprochement quotidien', async () => {
    const { cookie } = await activeUser();
    h.fake.control.silence(true);
    const dep = await open(cookie, 0);
    await runCron('0 3 * * *');
    expect((await depositRow(dep.id)).status).toBe('CREDITED');
  });

  it('0 * * * * : purge, sans toucher aux dépôts', async () => {
    const { cookie } = await activeUser();
    const dep = await open(cookie, 9);
    await runCron('0 * * * *');
    expect((await depositRow(dep.id)).status).toBe('PENDING');
  });
});

describe('configuration SasPay incohérente (critère 21)', () => {
  it('URL live en local : 503, aucun dépôt, la clé n’apparaît ni dans la réponse ni dans les logs', async () => {
    const { cookie } = await activeUser();
    setSaspayClientFactoryForTests(null);
    const capture = captureLogs();
    const before = await withSql((sql) => sql`SELECT count(*)::int AS n FROM deposits`);
    try {
      const { post } = await import('./helpers.ts');
      const res = await post(
        '/api/deposits',
        { amount: 5000, network: 'moov_bf', phone: payerPhone(0) },
        {
          cookie,
          headers: { 'Idempotency-Key': crypto.randomUUID() },
          overrides: { SASPAY_BASE_URL: 'https://api.saspay.me/api/v1', LOG_LEVEL: 'debug' },
        },
      );
      expect(res.status).toBe(503);
      expect(JSON.stringify(await res.json<unknown>())).not.toContain('sk_test');
    } finally {
      capture.restore();
    }
    const joined = capture.lines.join('\n');
    expect(joined).toContain('deposit.provider_config_invalid');
    expect(joined).not.toContain('sk_test_fake_local_only');
    const after = await withSql((sql) => sql`SELECT count(*)::int AS n FROM deposits`);
    expect(after[0]?.n).toBe(before[0]?.n);
  });
});
