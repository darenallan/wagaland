import * as v from 'valibot';
import type { Logger } from '../../lib/logger.ts';
import { signPayoutOrder } from './signature.ts';
import type {
  PayoutOrder,
  PayoutRelayClient,
  ProviderPayoutStatus,
  SendOutcome,
  VerifyOutcome,
} from './types.ts';

export interface PayoutRelayConfig {
  /** `PAYOUT_RELAY_URL` : la SEULE destination des ordres (sans slash final). */
  readonly baseUrl: string;
  /** Clé HMAC des ordres (`PAYOUT_ORDER_HMAC_KEY`), jamais journalisée. */
  readonly hmacKey: string;
  /** Jeton de service Cloudflare Access devant le tunnel. */
  readonly accessClientId: string;
  readonly accessClientSecret: string;
  /** Délai d'envoi d'un ordre (ms) : doit dépasser celui du relais vers SasPay (20 s). Défaut 25 000. */
  readonly sendTimeoutMs?: number;
  /** Délai d'une vérification (ms). Défaut 15 000. */
  readonly verifyTimeoutMs?: number;
  readonly fetch?: typeof fetch;
  /** Horloge en ms (tests). */
  readonly now?: () => number;
}

const uuid = v.pipe(v.string(), v.uuid());
const SendResponse = v.object({
  outcome: v.picklist(['accepted', 'rejected', 'unknown']),
  payoutId: v.optional(uuid),
  code: v.optional(v.pipe(v.string(), v.maxLength(64))),
});
const whole = v.optional(v.nullable(v.pipe(v.number(), v.integer(), v.minValue(0))));
const VerifyResponse = v.object({
  outcome: v.optional(v.picklist(['unknown'])),
  providerStatus: v.optional(v.string()),
  netAmount: whole,
  requestedAmount: whole,
  currency: v.optional(v.nullable(v.string())),
  flowDirection: v.optional(v.nullable(v.string())),
});

const STATUSES: Readonly<Record<string, ProviderPayoutStatus>> = {
  PENDING: 'PENDING',
  SUCCESS: 'SUCCESS',
  FAILED: 'FAILED',
};

/**
 * Client du relais. Règles : une 2xx bien formée est la seule réponse « utile » ; toute autre issue (réseau,
 * délai, 3xx, 4xx, 5xx, corps illisible) est `unknown` — on ne libère JAMAIS des fonds sur un doute.
 */
export function createPayoutRelayClient(config: PayoutRelayConfig, log: Logger): PayoutRelayClient {
  const fetcher = config.fetch ?? fetch;
  const base = config.baseUrl.replace(/\/+$/, '');
  const now = config.now ?? Date.now;

  async function post(
    path: string,
    body: string,
    timeoutMs: number,
  ): Promise<{ status: number; json: unknown } | { error: 'timeout' | 'network' }> {
    const timestamp = String(Math.floor(now() / 1000));
    const signature = await signPayoutOrder(config.hmacKey, timestamp, body);
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort();
    }, timeoutMs);
    try {
      const res = await fetcher(`${base}${path}`, {
        method: 'POST',
        redirect: 'manual',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          'X-Order-Timestamp': timestamp,
          'X-Order-Signature': signature,
          'CF-Access-Client-Id': config.accessClientId,
          'CF-Access-Client-Secret': config.accessClientSecret,
        },
        body,
      });
      const json: unknown = await res.json().catch(() => null);
      return { status: res.status, json };
    } catch (err) {
      return { error: controller.signal.aborted || isAbort(err) ? 'timeout' : 'network' };
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    async sendPayout(order: PayoutOrder): Promise<SendOutcome> {
      const res = await post('/v1/payouts', JSON.stringify(order), config.sendTimeoutMs ?? 25_000);
      if ('error' in res) {
        log.warn('payout_relay.send_failed', { orderId: order.orderId, reason: res.error });
        return { outcome: 'unknown', code: res.error, relayRefused: false };
      }
      if (res.status !== 200) {
        // Le relais refuse l'ordre (signature, plafond, pause, journal…) : rien n'est parti, mais on n'en déduit
        // rien non plus — fonds bloqués, alerte, nouvel essai plus tard.
        log.error('payout_relay.refused', { orderId: order.orderId, status: res.status });
        return { outcome: 'unknown', code: `relay_${String(res.status)}`, relayRefused: true };
      }
      const parsed = v.safeParse(SendResponse, res.json);
      if (!parsed.success) {
        log.error('payout_relay.invalid_response', { orderId: order.orderId });
        return { outcome: 'unknown', code: 'invalid_response', relayRefused: false };
      }
      const out = parsed.output;
      if (out.outcome === 'accepted') {
        return out.payoutId === undefined
          ? { outcome: 'unknown', code: 'invalid_response', relayRefused: false }
          : { outcome: 'accepted', payoutId: out.payoutId };
      }
      if (out.outcome === 'rejected') return { outcome: 'rejected', code: out.code ?? 'rejected' };
      return { outcome: 'unknown', code: out.code ?? 'unknown', relayRefused: false };
    },

    async verifyPayout(payoutId: string): Promise<VerifyOutcome> {
      const res = await post(
        '/v1/payouts/verify',
        JSON.stringify({ payoutId }),
        config.verifyTimeoutMs ?? 15_000,
      );
      if ('error' in res) return { outcome: 'unknown', code: res.error };
      if (res.status !== 200) return { outcome: 'unknown', code: `relay_${String(res.status)}` };
      const parsed = v.safeParse(VerifyResponse, res.json);
      if (!parsed.success || parsed.output.outcome === 'unknown') {
        return { outcome: 'unknown', code: 'invalid_response' };
      }
      const o = parsed.output;
      return {
        outcome: 'verified',
        status: STATUSES[o.providerStatus ?? ''] ?? 'UNKNOWN',
        flowDirection: o.flowDirection ?? null,
        currency: o.currency ?? null,
        requestedAmount: o.requestedAmount ?? null,
        netAmount: o.netAmount ?? null,
      };
    },
  };
}

function isAbort(err: unknown): boolean {
  return err instanceof DOMException && (err.name === 'AbortError' || err.name === 'TimeoutError');
}
