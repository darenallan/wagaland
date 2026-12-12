import { Hono } from 'hono';
import * as v from 'valibot';
import type { HonoEnv, WebhookQueueMessage } from '../../env.ts';
import { sha256 } from '../../lib/crypto.ts';
import { withDb } from '../../lib/db-middleware.ts';
import { AppError } from '../../lib/errors.ts';
import { rateLimit } from '../../lib/rate-limit.ts';
import { checkWebhookSignature } from './signature.ts';

/**
 * `POST /api/webhooks/saspay` (doc 08 § 6). Ordre INVARIANT, rien n'est mis en file avant la dernière étape :
 * corps brut (≤ 16 Ko) → en-têtes → âge ≤ 300 s → signature → JSON → dédoublonnage → file → 200.
 * Le webhook n'est qu'un SIGNAL : son contenu (statut, montants) n'est jamais utilisé pour décider.
 */
export const WEBHOOK_BODY_MAX_BYTES = 16 * 1024;

export const webhookRoutes = new Hono<HonoEnv>();

const WebhookPayload = v.object({
  event: v.string(),
  data: v.object({ id: v.pipe(v.string(), v.uuid()) }),
});

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

webhookRoutes.post(
  '/saspay',
  rateLimit((env) => env.WEBHOOK_LIMITER),
  withDb,
  async (c) => {
    const log = c.get('logger');
    const declared = Number.parseInt(c.req.header('content-length') ?? '', 10);
    if (Number.isFinite(declared) && declared > WEBHOOK_BODY_MAX_BYTES)
      throw new AppError('payload_too_large');
    const rawBody = new Uint8Array(await c.req.arrayBuffer());
    if (rawBody.length > WEBHOOK_BODY_MAX_BYTES) throw new AppError('payload_too_large');

    const secret = c.env.SASPAY_WEBHOOK_SECRET;
    if (secret === undefined || secret === '') {
      log.error('webhook.secret_missing');
      throw new AppError('service_unavailable');
    }
    const previous = c.env.SASPAY_WEBHOOK_SECRET_PREVIOUS;
    const timestamp = c.req.header('X-Webhook-Timestamp');
    const check = await checkWebhookSignature({
      rawBody,
      signature: c.req.header('X-Webhook-Signature'),
      timestamp,
      secrets: previous === undefined || previous === '' ? [secret] : [secret, previous],
      nowSeconds: Math.floor(Date.now() / 1000),
    });
    if (check !== 'ok') {
      // Seule la RAISON est journalisée : jamais la signature, l'horodatage reçu ni le corps.
      log.warn('webhook.rejected', { reason: check });
      throw new AppError('webhook_signature_invalid');
    }

    let json: unknown;
    try {
      json = JSON.parse(new TextDecoder().decode(rawBody));
    } catch {
      json = null;
    }
    const parsed = v.safeParse(WebhookPayload, json);
    // Authentifié mais sans effet pour nous (webhook.test, settlement.*, charge inattendue) : acquitté sans file.
    if (!parsed.success || !parsed.output.event.startsWith('transaction.')) {
      log.info('webhook.ignored');
      return c.json({ received: true });
    }
    const { event, data } = parsed.output;
    if (!/^transaction\.[a-z_]{1,30}$/.test(event)) {
      log.info('webhook.ignored');
      return c.json({ received: true });
    }

    const sql = c.get('sql');
    const dedupeKey = `${event}:${data.id}`;
    const upserted = await sql<{ id: string }[]>`
      INSERT INTO webhook_events (dedupe_key, event, saspay_payment_id, body_sha256, signed_at)
      VALUES (${dedupeKey}, ${event}, ${data.id}, decode(${toHex(await sha256(rawBody))}, 'hex'),
              to_timestamp(${Number(timestamp)}))
      ON CONFLICT (dedupe_key) DO UPDATE SET attempts = webhook_events.attempts + 1
      RETURNING id`;
    const row = upserted[0];
    if (!row) throw new Error('INSERT webhook_events sans ligne');

    // « Réserve puis envoie » : au plus un envoyeur à la fois ; en cas d'échec d'envoi on rend la réservation.
    const claimed = await sql`
      UPDATE webhook_events SET enqueued_at = now() WHERE id = ${row.id} AND enqueued_at IS NULL RETURNING id`;
    if (claimed.length === 0) {
      log.info('webhook.duplicate', { event });
      return c.json({ received: true });
    }
    const message: WebhookQueueMessage = {
      v: 1,
      webhookEventId: row.id,
      saspayPaymentId: data.id,
      event,
    };
    try {
      if (c.env.WEBHOOK_QUEUE === undefined) throw new Error('WEBHOOK_QUEUE absente');
      await c.env.WEBHOOK_QUEUE.send(message);
    } catch (err) {
      await sql`UPDATE webhook_events SET enqueued_at = NULL WHERE id = ${row.id}`;
      log.error('webhook.enqueue_failed', { err });
      // 500 : SasPay réessaiera (immédiat, +30 s, +5 min, +30 min, +2 h).
      throw err instanceof Error ? err : new Error('enqueue');
    }
    log.info('webhook.accepted', { event });
    return c.json({ received: true });
  },
);
