import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runDepositMatching } from '../src/jobs/deposits-matching.ts';
import { runDepositReconcile } from '../src/jobs/deposits-reconcile.ts';
import { runPurge } from '../src/jobs/purge.ts';
import { resetDb, withSql } from './helpers.ts';
import {
  activeUser,
  closeLeftoverDeposits,
  createDepositRequest,
  creditEntries,
  depositRow,
  FAKE_KEY,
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

async function open(cookie: string, lastDigit: number, amount = 5000) {
  const res = await createDepositRequest(
    cookie,
    { amount, network: 'moov_bf', phone: payerPhone(lastDigit) },
    { harness: h },
  );
  expect(res.status).toBe(201);
  const dep = await res.json<{ id: string }>();
  const payment = h.fake.control.payments().find((p) => p.depositId === dep.id);
  return { id: dep.id, paymentId: payment?.id ?? '' };
}

/** Un paiement chez SasPay qui ne correspond à AUCUN de nos dépôts (créé hors de l'application). */
async function foreignPayment(): Promise<string> {
  const res = await h.fake.handle(
    new Request('http://localhost:8788/api/v1/payments/softpay/', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${FAKE_KEY}`,
        'Idempotency-Key': crypto.randomUUID(),
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        amount: '7000.00',
        currency: 'XOF',
        country: 'BF',
        network: 'moov_bf',
        customer: { email: 'x@y.z', first_name: 'A', last_name: 'B', phone: '+22670000000' },
      }),
    }),
  );
  const { id } = await res.json<{ id: string }>();
  h.fake.control.setStatus(id, { status: 'SUCCESS' });
  return id;
}

describe('rapprochement quotidien (critère 17)', () => {
  it('orphelin SasPay : alerte seule, aucun crédit, aucun dépôt créé', async () => {
    const base = await runDepositMatching(h.env);
    await foreignPayment();
    const before = await withSql((sql) => sql`SELECT count(*)::int AS n FROM deposits`);
    const report = await runDepositMatching(h.env);
    expect(report?.orphans).toBe((base?.orphans ?? 0) + 1);
    const after = await withSql((sql) => sql`SELECT count(*)::int AS n FROM deposits`);
    expect(after[0]?.n).toBe(before[0]?.n);
  });

  it('CREDITED sans contrepartie SasPay : deposit.mismatch, le dépôt ne bouge pas', async () => {
    const { cookie } = await activeUser();
    const base = await runDepositMatching(h.env);
    const dep = await open(cookie, 0);
    await h.fake.control.sendWebhook({ paymentId: dep.paymentId });
    await h.drain();
    expect((await depositRow(dep.id)).status).toBe('CREDITED');
    expect((await runDepositMatching(h.env))?.mismatches).toBe(base?.mismatches ?? 0); // SasPay confirme : pas d'écart
    h.fake.control.reset();
    const report = await runDepositMatching(h.env);
    expect(report?.mismatches).toBe((base?.mismatches ?? 0) + 1);
    expect((await depositRow(dep.id)).status).toBe('CREDITED');
    expect(await creditEntries(dep.id)).toBe(1);
  });

  it('CREDITED dont le montant diffère chez SasPay : deposit.mismatch', async () => {
    const { cookie } = await activeUser();
    const dep = await open(cookie, 0);
    await h.fake.control.sendWebhook({ paymentId: dep.paymentId });
    await h.drain();
    const base = await runDepositMatching(h.env);
    h.fake.control.setStatus(dep.paymentId, { requestedAmount: '6000.00' });
    const report = await runDepositMatching(h.env);
    expect(report?.mismatches).toBe((base?.mismatches ?? 0) + 1);
  });

  it('FAILED chez nous mais SUCCESS chez SasPay : REVIEW late_success_after_failure, jamais de crédit automatique', async () => {
    const { cookie } = await activeUser();
    const dep = await open(cookie, 0);
    await withSql(
      (sql) =>
        sql`UPDATE deposits SET status = 'FAILED', reason = 'provider_failed' WHERE id = ${dep.id}`,
    );
    h.fake.control.setStatus(dep.paymentId, { status: 'SUCCESS' });
    const report = await runDepositMatching(h.env);
    expect(report?.reviews).toBeGreaterThanOrEqual(1);
    expect(await depositRow(dep.id)).toMatchObject({
      status: 'REVIEW',
      reason: 'late_success_after_failure',
    });
    expect(await creditEntries(dep.id)).toBe(0);
  });

  it('SUCCESS chez SasPay et PENDING chez nous (webhook perdu) : crédité par la voie normale', async () => {
    const { cookie } = await activeUser();
    h.fake.control.silence(true);
    const dep = await open(cookie, 0);
    const report = await runDepositMatching(h.env);
    expect(report?.settledLate).toBeGreaterThanOrEqual(1);
    expect((await depositRow(dep.id)).status).toBe('CREDITED');
    expect(await creditEntries(dep.id)).toBe(1);
  });

  it('EXPIRED depuis 2 jours puis SUCCESS : crédité ; au-delà de 7 jours : jamais', async () => {
    const { cookie } = await activeUser();
    const late = await open(cookie, 9);
    const dead = await open(cookie, 9);
    for (const dep of [late, dead]) {
      await withSql(
        (sql) =>
          sql`UPDATE deposits SET expires_at = now() - interval '1 minute', last_verified_at = NULL WHERE id = ${dep.id}`,
      );
    }
    await runDepositReconcile(h.env);
    expect((await depositRow(late.id)).status).toBe('EXPIRED');
    await withSql(async (sql) => {
      await sql`UPDATE deposits SET expires_at = now() - interval '2 days' WHERE id = ${late.id}`;
      await sql`UPDATE deposits SET expires_at = now() - interval '8 days' WHERE id = ${dead.id}`;
    });
    h.fake.control.setStatus(late.paymentId, { status: 'SUCCESS' });
    h.fake.control.setStatus(dead.paymentId, { status: 'SUCCESS' });
    await runDepositMatching(h.env);
    expect((await depositRow(late.id)).status).toBe('CREDITED');
    expect((await depositRow(dead.id)).status).toBe('EXPIRED');
    expect(await creditEntries(dead.id)).toBe(0);
  });

  it('les invariants du grand livre sont vérifiés par le même cron', async () => {
    const report = await runDepositMatching(h.env);
    expect(report?.invariantViolations).toBe(0);
  });

  it('SasPay injoignable : le rapport n’est pas produit, rien ne bouge', async () => {
    h.fake.control.failNext('500', 1);
    expect(await runDepositMatching(h.env)).toBeNull();
  });
});

describe('purge', () => {
  it('webhook_events de plus de 90 jours supprimés, les récents conservés', async () => {
    await withSql(async (sql) => {
      await sql`
        INSERT INTO webhook_events (dedupe_key, event, saspay_payment_id, body_sha256, signed_at, received_at)
        VALUES ('transaction.success:old-test', 'transaction.success', gen_random_uuid(), decode(${'cd'.repeat(32)}, 'hex'), now(), now() - interval '91 days'),
               ('transaction.success:new-test', 'transaction.success', gen_random_uuid(), decode(${'cd'.repeat(32)}, 'hex'), now(), now())
        ON CONFLICT DO NOTHING`;
    });
    const result = await runPurge(h.env);
    expect(result?.webhooks).toBeGreaterThanOrEqual(1);
    const rows = await withSql(
      (sql) => sql`SELECT dedupe_key FROM webhook_events WHERE dedupe_key LIKE '%-test'`,
    );
    expect(rows.map((r) => String(r.dedupe_key))).toEqual(['transaction.success:new-test']);
    await withSql(
      (sql) => sql`DELETE FROM webhook_events WHERE dedupe_key = 'transaction.success:new-test'`,
    );
  });
});
