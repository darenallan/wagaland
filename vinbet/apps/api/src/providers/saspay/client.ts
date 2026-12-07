import * as v from 'valibot';
import type { Logger } from '../../lib/logger.ts';
import { ceilSaspayAmount, floorSaspayAmount, fromSaspayAmount, toSaspayAmount } from './amount.ts';
import {
  ProviderError,
  type CheckoutSession,
  type CheckoutSessionInput,
  type CheckoutStatus,
  type InitPaymentInput,
  type InitPaymentResult,
  type PayoutFeeTier,
  type PaymentStatus,
  type ProviderNetwork,
  type ProviderRate,
  type ProviderTransaction,
  type SaspayClient,
  type VerifiedPayment,
} from './types.ts';

export interface SaspayConfig {
  /** `SASPAY_BASE_URL`, ex. `https://api.saspay.me/api/v1` : la SEULE destination des appels. */
  readonly baseUrl: string;
  /** Clé PAYIN (`Authorization: Bearer`), jamais journalisée. */
  readonly apiKey: string;
  /** Délai d'un appel qui crée un paiement (ms). Défaut 10 000. */
  readonly writeTimeoutMs?: number;
  /** Délai d'une lecture (ms). Défaut 8 000. */
  readonly readTimeoutMs?: number;
  /** Injection pour les tests ; défaut : `fetch` global. */
  readonly fetch?: typeof fetch;
}

const uuid = v.pipe(v.string(), v.uuid());
const optStr = v.optional(v.nullable(v.string()));
const optAny = v.optional(v.unknown());

const InitResponse = v.object({ id: uuid, status: v.string(), checkout_url: optStr });
const VerifyResponse = v.object({
  id: uuid,
  status: v.string(),
  flow_direction: optStr,
  currency: optStr,
  requested_amount: optAny,
  net_amount: optAny,
  debited_amount: optAny,
  external_reference: optStr,
});
const NetworksPage = v.object({
  results: v.array(v.object({ code: v.string(), is_active: v.boolean() })),
  next: optStr,
});
const Tier = v.object({ min_amount: optAny, max_amount: optAny });
const PayoutTier = v.object({
  min_amount: optAny,
  max_amount: optAny,
  percent: optAny,
  fixed: optAny,
  floor_amount: optAny,
  cap_amount: optAny,
});
const RatesResponse = v.array(
  v.object({
    country_code: v.string(),
    network_code: v.string(),
    payin: v.optional(
      v.nullable(
        v.object({
          available: v.boolean(),
          otp_required: v.optional(v.boolean(), false),
          otp_instructions: optStr,
          tiers: v.optional(v.array(Tier), []),
        }),
      ),
    ),
    payout: v.optional(
      v.nullable(
        v.object({
          available: v.boolean(),
          otp_required: v.optional(v.boolean(), false),
          tiers: v.optional(v.array(PayoutTier), []),
        }),
      ),
    ),
  }),
);

/** `"1.800"` → 1800 (millièmes de pour cent) ; `null` si ce n'est pas un pourcentage lisible. */
function percentMilli(raw: unknown): number | null {
  if (typeof raw !== 'string') return null;
  const m = /^(\d{1,3})(?:\.(\d{1,6}))?$/.exec(raw.trim());
  if (!m) return null;
  const milli = Math.ceil(Number(`${m[1] ?? '0'}.${m[2] ?? '0'}`) * 1000 - 1e-9);
  return Number.isSafeInteger(milli) ? milli : null;
}

function payoutTiers(
  tiers: readonly {
    min_amount?: unknown;
    max_amount?: unknown;
    percent?: unknown;
    fixed?: unknown;
    floor_amount?: unknown;
    cap_amount?: unknown;
  }[],
): PayoutFeeTier[] {
  const out: PayoutFeeTier[] = [];
  for (const t of tiers) {
    const pct = percentMilli(t.percent);
    const min = ceilSaspayAmount(t.min_amount);
    const fixed = ceilSaspayAmount(t.fixed ?? '0.00');
    if (pct === null || min === null || fixed === null) continue; // palier illisible : ignoré (estimation seulement)
    out.push({
      minAmount: min,
      maxAmount: floorSaspayAmount(t.max_amount),
      percentMilli: pct,
      fixed,
      floor: ceilSaspayAmount(t.floor_amount),
      cap: ceilSaspayAmount(t.cap_amount),
    });
  }
  return out;
}
const CheckoutCreateResponse = v.object({ id: uuid, checkout_url: v.string() });
const CheckoutStatusResponse = v.object({
  status: v.string(),
  transaction_id: v.optional(v.nullable(uuid)),
  transaction_status: optStr,
});
const TransactionsPage = v.object({
  results: v.array(
    v.object({
      id: uuid,
      status: v.string(),
      flow_direction: optStr,
      currency: optStr,
      requested_amount: optAny,
      net_amount: optAny,
      created_at: optStr,
    }),
  ),
  next: optStr,
});

export function toPaymentStatus(raw: string): PaymentStatus {
  switch (raw) {
    case 'PENDING':
    case 'SUCCESS':
    case 'FAILED':
    case 'CANCELLED':
      return raw;
    default:
      return 'UNKNOWN';
  }
}

function isObject(x: unknown): x is Record<string, unknown> {
  return typeof x === 'object' && x !== null && !Array.isArray(x);
}

/** Code d'erreur stable de SasPay (`{ code }` plat ou `{ error: { code } }` enveloppé), sinon `undefined`. */
function errorCodeOf(json: unknown): string | undefined {
  if (!isObject(json)) return undefined;
  const nested = json.error;
  if (isObject(nested) && typeof nested.code === 'string') return nested.code;
  return typeof json.code === 'string' ? json.code : undefined;
}

function httpError(status: number, json: unknown): ProviderError {
  const providerCode = errorCodeOf(json);
  const options =
    providerCode === undefined ? { httpStatus: status } : { httpStatus: status, providerCode };
  if (status === 401 || status === 403) return new ProviderError('auth', options);
  if (status === 409) return new ProviderError('conflict', options);
  if (status === 429) return new ProviderError('rate_limited', options);
  if (status >= 500) return new ProviderError('unavailable', options);
  return new ProviderError('rejected', options);
}

/** Accepte la forme plate et l'enveloppe `{ success, data, code }` (doc 08 § 5). */
export function unwrapEnvelope(json: unknown): unknown {
  if (isObject(json) && typeof json.success === 'boolean') {
    if (!json.success) throw httpError(typeof json.code === 'number' ? json.code : 422, json);
    return 'data' in json ? json.data : json;
  }
  return json;
}

function parse<S extends v.GenericSchema>(schema: S, data: unknown): v.InferOutput<S> {
  const result = v.safeParse(schema, data);
  if (!result.success) throw new ProviderError('invalid_response');
  return result.output;
}

function nonEmpty(value: string | null | undefined): string | null {
  return value === undefined || value === null || value.trim() === '' ? null : value;
}

export function createSaspayClient(config: SaspayConfig, log: Logger): SaspayClient {
  const base = config.baseUrl.replace(/\/+$/, '');
  const doFetch = config.fetch ?? fetch;
  const writeTimeout = config.writeTimeoutMs ?? 10_000;
  const readTimeout = config.readTimeoutMs ?? 8_000;

  async function call(
    label: string,
    method: 'GET' | 'POST',
    path: string,
    options: {
      query?: Record<string, string>;
      body?: unknown;
      idempotencyKey?: string;
      timeoutMs: number;
    },
  ): Promise<unknown> {
    const url = new URL(`${base}${path}`);
    for (const [k, val] of Object.entries(options.query ?? {})) url.searchParams.set(k, val);
    const headers: Record<string, string> = {
      Authorization: `Bearer ${config.apiKey}`,
      Accept: 'application/json',
    };
    if (options.body !== undefined) headers['Content-Type'] = 'application/json';
    if (options.idempotencyKey !== undefined) headers['Idempotency-Key'] = options.idempotencyKey;

    const started = Date.now();
    let status = 0;
    try {
      const res = await doFetch(url, {
        method,
        headers,
        ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
        // Aucune redirection suivie : une seule destination, SASPAY_BASE_URL (doc 13 § V4 ter).
        // (`redirect: 'error'` exige un drapeau de compatibilité workerd : on bloque et on rejette les 3xx.)
        redirect: 'manual',
        signal: AbortSignal.timeout(options.timeoutMs),
      });
      status = res.status;
      if (res.status >= 300 && res.status < 400)
        throw new ProviderError('invalid_response', { httpStatus: res.status });
      const text = await res.text();
      let json: unknown = null;
      try {
        json = text === '' ? null : JSON.parse(text);
      } catch {
        json = null;
      }
      if (!res.ok) throw httpError(res.status, json);
      if (json === null) throw new ProviderError('invalid_response', { httpStatus: res.status });
      return unwrapEnvelope(json);
    } catch (err) {
      if (err instanceof ProviderError) throw err;
      const name = (err as { name?: unknown } | null)?.name;
      if (name === 'TimeoutError' || name === 'AbortError') throw new ProviderError('timeout');
      throw new ProviderError('unavailable');
    } finally {
      // Jamais de corps, d'en-tête ni de numéro : seulement l'appel, le statut et la durée.
      log.debug('saspay.call', { label, status, durationMs: Date.now() - started });
    }
  }

  return {
    async listNetworks(): Promise<ProviderNetwork[]> {
      const out: ProviderNetwork[] = [];
      for (let page = 1; page <= 10; page += 1) {
        const data = parse(
          NetworksPage,
          await call('networks', 'GET', '/networks/', {
            query: { page: String(page), page_size: '100' },
            timeoutMs: readTimeout,
          }),
        );
        for (const n of data.results) out.push({ code: n.code, isActive: n.is_active });
        if (nonEmpty(data.next) === null) break;
      }
      return out;
    },

    async getMyRates(): Promise<ProviderRate[]> {
      const rows = parse(
        RatesResponse,
        await call('my-rates', 'GET', '/pricing/my-rates/', { timeoutMs: readTimeout }),
      );
      return rows.map((r) => {
        const payin = r.payin ?? null;
        const tiers = payin?.tiers ?? [];
        const mins = tiers
          .map((t) => ceilSaspayAmount(t.min_amount))
          .filter((n): n is number => n !== null);
        const maxs = tiers
          .map((t) => floorSaspayAmount(t.max_amount))
          .filter((n): n is number => n !== null);
        return {
          countryCode: r.country_code,
          networkCode: r.network_code,
          payinAvailable: payin?.available === true,
          otpRequired: payin?.otp_required === true,
          otpInstructions: nonEmpty(payin?.otp_instructions),
          minAmount: mins.length > 0 ? Math.min(...mins) : null,
          maxAmount: maxs.length > 0 ? Math.max(...maxs) : null,
          // Un réseau de retrait qui exige un OTP n'est pas géré en L5 (doc 08 § 17) : non disponible.
          payoutAvailable: r.payout?.available === true && !r.payout.otp_required,
          payoutTiers: payoutTiers(r.payout?.tiers ?? []),
        };
      });
    },

    async initPayment(input: InitPaymentInput): Promise<InitPaymentResult> {
      const body = {
        amount: toSaspayAmount(input.amount),
        currency: 'XOF',
        country: input.country,
        network: input.network,
        description: 'Dépôt VinBet',
        customer: {
          email: input.email,
          first_name: input.firstName,
          last_name: input.lastName,
          phone: input.phone,
        },
        fee_charge_mode: 'ADD_ON',
        return_url: input.returnUrl,
        ...(input.otp === undefined ? {} : { otp: input.otp }),
        metadata: { deposit_id: input.depositId },
      };
      const data = parse(
        InitResponse,
        await call('softpay', 'POST', '/payments/softpay/', {
          body,
          idempotencyKey: input.depositId,
          timeoutMs: writeTimeout,
        }),
      );
      return {
        paymentId: data.id,
        status: toPaymentStatus(data.status),
        checkoutUrl: nonEmpty(data.checkout_url),
      };
    },

    async verifyPayment(paymentId: string): Promise<VerifiedPayment> {
      const data = parse(
        VerifyResponse,
        await call('verify', 'GET', `/payments/${encodeURIComponent(paymentId)}/verify/`, {
          timeoutMs: readTimeout,
        }),
      );
      return {
        id: data.id,
        status: toPaymentStatus(data.status),
        flowDirection: nonEmpty(data.flow_direction),
        currency: nonEmpty(data.currency),
        requestedAmount: fromSaspayAmount(data.requested_amount),
        netAmount: fromSaspayAmount(data.net_amount),
        debitedAmount: fromSaspayAmount(data.debited_amount),
        externalReference: nonEmpty(data.external_reference),
      };
    },

    async confirmOtp(paymentId: string, otp: string): Promise<void> {
      await call('confirm-otp', 'POST', `/payments/${encodeURIComponent(paymentId)}/confirm-otp/`, {
        body: { otp },
        timeoutMs: writeTimeout,
      });
    },

    async createCheckoutSession(input: CheckoutSessionInput): Promise<CheckoutSession> {
      const data = parse(
        CheckoutCreateResponse,
        await call('checkout-create', 'POST', '/checkout-sessions/', {
          body: {
            amount: toSaspayAmount(input.amount),
            currency: 'XOF',
            description: 'Dépôt VinBet',
            country: input.country,
            customer_email: input.email,
            customer_name: input.name,
            return_url: input.returnUrl,
            expires_at: input.expiresAt.toISOString(),
            fee_charge_mode: 'ADD_ON',
            metadata: { deposit_id: input.depositId },
          },
          timeoutMs: writeTimeout,
        }),
      );
      return { sessionId: data.id, checkoutUrl: data.checkout_url };
    },

    async checkoutStatus(sessionId: string): Promise<CheckoutStatus> {
      const data = parse(
        CheckoutStatusResponse,
        await call(
          'checkout-status',
          'GET',
          `/checkout-sessions/${encodeURIComponent(sessionId)}/status/`,
          {
            timeoutMs: readTimeout,
          },
        ),
      );
      const ts = nonEmpty(data.transaction_status);
      return {
        status: data.status,
        transactionId: data.transaction_id ?? null,
        transactionStatus: ts === null ? null : toPaymentStatus(ts),
      };
    },

    async listTransactions(since: Date): Promise<ProviderTransaction[]> {
      const out: ProviderTransaction[] = [];
      let cursor: string | null = null;
      for (let page = 0; page < 50; page += 1) {
        const query: Record<string, string> = {
          flow_direction: 'INBOUND',
          created_at__gte: since.toISOString(),
          page_size: '200',
        };
        if (cursor !== null) query.cursor = cursor;
        const data = parse(
          TransactionsPage,
          await call('transactions', 'GET', '/transactions/', { query, timeoutMs: readTimeout }),
        );
        for (const t of data.results) {
          out.push({
            id: t.id,
            status: toPaymentStatus(t.status),
            flowDirection: nonEmpty(t.flow_direction),
            currency: nonEmpty(t.currency),
            requestedAmount: fromSaspayAmount(t.requested_amount),
            netAmount: fromSaspayAmount(t.net_amount),
            createdAt: nonEmpty(t.created_at),
          });
        }
        const next = nonEmpty(data.next);
        if (next === null) break;
        // On ne suit JAMAIS l'URL `next` : on n'en retient que le curseur (une seule destination).
        let nextCursor: string | null;
        try {
          nextCursor = new URL(next).searchParams.get('cursor');
        } catch {
          nextCursor = null;
        }
        if (nextCursor === null) throw new ProviderError('invalid_response');
        cursor = nextCursor;
      }
      return out;
    },
  };
}
