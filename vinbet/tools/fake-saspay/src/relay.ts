import { COUNTRIES } from '@vinbet/shared/countries';

/**
 * Faux relais de payout (doc 08 §§ 21-22) : même contrat HTTP et mêmes règles que `apps/payout-relay` (Go),
 * pour le développement local et les tests d'API en processus. Il porte la clé PAYOUT et appelle le faux SasPay ;
 * le Worker, lui, ne la voit jamais. Le vrai relais reste la référence : cette copie est vérifiée par les mêmes
 * vecteurs de signature (`packages/shared/test-vectors/payout-order.json`).
 */

export interface FakeRelayOptions {
  /** Clé HMAC partagée avec le Worker (`PAYOUT_ORDER_HMAC_KEY`). */
  readonly hmacKey: string;
  readonly payoutApiKey: string;
  /** Appelle le faux SasPay (en processus ou par `fetch`). */
  readonly saspay: (request: Request) => Promise<Response>;
  /** Base de l'API SasPay vue par le relais (`…/api/v1`). */
  readonly saspayBase?: string;
  readonly emailDomain?: string;
  /** Plafond par ordre (`MAX_ORDER_AMOUNT` du relais). */
  readonly maxOrderAmount?: number;
  /** Plafond du jour UTC (`MAX_DAILY_AMOUNT` du relais). */
  readonly maxDailyAmount?: number;
  /** Si défini, `CF-Access-Client-Id/-Secret` doivent correspondre (Cloudflare Access devant le tunnel). */
  readonly access?: { readonly clientId: string; readonly clientSecret: string };
  readonly now?: () => number;
}

export interface RelayCall {
  readonly path: string;
  readonly body: unknown;
}

type Outcome = 'accepted' | 'rejected' | 'unknown';

interface JournalEntry {
  state: 'sending' | 'accepted' | 'rejected';
  amount: number;
  day: string;
  payoutId?: string;
  code?: string;
}

const encoder = new TextEncoder();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const MSISDN = /^\+[1-9][0-9]{7,14}$/;
const OPERATIONAL = new Set([
  'ip_not_whitelisted',
  'payout_not_enabled',
  'wallet_frozen',
  'no_route_available',
]);

const hex = (bytes: ArrayBuffer): string =>
  Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('');

/** Signature d'un ordre : hex(HMAC-SHA256(clé, "{timestamp}.{corps brut}")) — partagée avec le Worker (tests). */
export async function signOrder(key: string, timestamp: string, body: string): Promise<string> {
  const k = await crypto.subtle.importKey(
    'raw',
    encoder.encode(key),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  return hex(await crypto.subtle.sign('HMAC', k, encoder.encode(`${timestamp}.${body}`)));
}

function sameHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export interface FakeRelay {
  handle(request: Request): Promise<Response>;
  readonly control: {
    pause(on: boolean): void;
    /** Appels reçus et authentifiés (tests : « le relais n'a reçu qu'un seul ordre »). */
    calls(): readonly RelayCall[];
    reset(): void;
  };
}

export function createFakeRelay(options: FakeRelayOptions): FakeRelay {
  const now = options.now ?? Date.now;
  const base = (options.saspayBase ?? 'http://fake-saspay.invalid/api/v1').replace(/\/+$/, '');
  const emailDomain = options.emailDomain ?? 'example.invalid';
  const maxOrder = options.maxOrderAmount ?? 500_000;
  const maxDaily = options.maxDailyAmount ?? 5_000_000;
  const callingCodes = new Map<string, string>(COUNTRIES.map((c) => [c.iso2, `+${c.callingCode}`]));
  const networks = new Map<string, Set<string>>(
    COUNTRIES.map((c) => [c.iso2, new Set<string>(c.networks.map((n) => n.code))]),
  );

  let journal = new Map<string, JournalEntry>();
  let calls: RelayCall[] = [];
  let paused = false;
  const locks = new Map<string, Promise<unknown>>();

  const json = (status: number, body: unknown): Response => Response.json(body, { status });
  const day = (): string => new Date(now()).toISOString().slice(0, 10);

  /** Un seul appel SasPay à la fois pour un même ordre (comme le verrou du relais Go). */
  async function exclusive<T>(orderId: string, fn: () => Promise<T>): Promise<T> {
    const previous = locks.get(orderId) ?? Promise.resolve();
    const run = previous.then(fn, fn);
    locks.set(
      orderId,
      run.catch(() => undefined),
    );
    return run;
  }

  async function authenticate(request: Request, raw: string): Promise<Response | null> {
    if (options.access !== undefined) {
      if (
        request.headers.get('CF-Access-Client-Id') !== options.access.clientId ||
        request.headers.get('CF-Access-Client-Secret') !== options.access.clientSecret
      ) {
        return json(403, { error: 'access_denied' });
      }
    }
    if (!(request.headers.get('Content-Type') ?? '').toLowerCase().startsWith('application/json')) {
      return json(415, { error: 'unsupported_media_type' });
    }
    if (raw.length > 4096) return json(413, { error: 'payload_too_large' });
    const timestamp = request.headers.get('X-Order-Timestamp') ?? '';
    const signature = request.headers.get('X-Order-Signature') ?? '';
    const seconds = /^\d{1,12}$/.test(timestamp) ? Number(timestamp) : Number.NaN;
    if (
      Number.isNaN(seconds) ||
      Math.abs(now() / 1000 - seconds) > 120 ||
      !sameHex(signature, await signOrder(options.hmacKey, timestamp, raw))
    ) {
      return json(401, { error: 'unauthorized' });
    }
    return null;
  }

  function validate(o: Record<string, unknown>): string | null {
    const allowed = new Set([
      'orderId',
      'country',
      'network',
      'msisdn',
      'amount',
      'currency',
      'issuedAt',
      'expiresAt',
    ]);
    if (Object.keys(o).some((k) => !allowed.has(k)) || Object.keys(o).length !== allowed.size)
      return 'bad_order';
    const { orderId, country, network, msisdn, amount, currency, issuedAt, expiresAt } = o;
    if (typeof orderId !== 'string' || !UUID.test(orderId)) return 'bad_order';
    if (!Number.isInteger(issuedAt) || !Number.isInteger(expiresAt)) return 'bad_order';
    const issued = issuedAt as number;
    const expires = expiresAt as number;
    if (expires <= issued || expires - issued > 600) return 'bad_order';
    if (now() / 1000 >= expires) return 'expired';
    const list = typeof country === 'string' ? networks.get(country) : undefined;
    if (list === undefined) return 'country_not_allowed';
    if (typeof network !== 'string' || !list.has(network)) return 'network_not_in_country';
    if (currency !== 'XOF') return 'currency_invalid';
    if (!Number.isInteger(amount) || (amount as number) <= 0 || (amount as number) > maxOrder)
      return 'amount_invalid';
    const code = callingCodes.get(country as string) ?? '';
    if (typeof msisdn !== 'string' || !MSISDN.test(msisdn) || !msisdn.startsWith(code))
      return 'msisdn_invalid';
    return null;
  }

  function dayTotal(): number {
    let total = 0;
    for (const e of journal.values())
      if (e.day === day() && e.state !== 'rejected') total += e.amount;
    return total;
  }

  async function initialize(o: {
    orderId: string;
    country: string;
    network: string;
    msisdn: string;
    amount: number;
  }): Promise<{ outcome: Outcome; payoutId?: string; code?: string }> {
    const body = JSON.stringify({
      amount: `${String(o.amount)}.00`,
      currency: 'XOF',
      country: o.country,
      description: 'Retrait VinBet',
      customer: {
        email: `w-${o.orderId.replaceAll('-', '')}@${emailDomain}`,
        phone: o.msisdn,
      },
      method: o.network,
      recipient: { msisdn: o.msisdn },
      metadata: { withdrawal_id: o.orderId },
      fee_charge_mode: 'DEDUCTED',
    });
    let res: Response;
    try {
      res = await options.saspay(
        new Request(`${base}/payouts/initialize/`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${options.payoutApiKey}`,
            'Content-Type': 'application/json',
            'Idempotency-Key': o.orderId,
          },
          body,
        }),
      );
    } catch {
      return { outcome: 'unknown', code: 'transport' };
    }
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    const obj = (typeof data.data === 'object' && data.data !== null ? data.data : data) as Record<
      string,
      unknown
    >;
    const code = typeof obj.code === 'string' ? obj.code : '';
    const safe = /^[a-z0-9_]{1,64}$/.test(code) ? code : `http_${String(res.status)}`;
    if (res.status === 200 || res.status === 201) {
      const id = obj.id;
      return typeof id === 'string' && UUID.test(id)
        ? { outcome: 'accepted', payoutId: id }
        : { outcome: 'unknown', code: 'invalid_response' };
    }
    if (
      [401, 403, 408, 409, 429].includes(res.status) ||
      res.status >= 500 ||
      (res.status >= 300 && res.status < 400)
    ) {
      return { outcome: 'unknown', code: safe };
    }
    if (res.status >= 400) {
      return OPERATIONAL.has(code)
        ? { outcome: 'unknown', code }
        : { outcome: 'rejected', code: safe };
    }
    return { outcome: 'unknown', code: safe };
  }

  async function create(request: Request): Promise<Response> {
    if (paused) return json(503, { error: 'paused' });
    const raw = await request.text();
    const denied = await authenticate(request, raw);
    if (denied !== null) return denied;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return json(422, { error: 'invalid_order', reason: 'bad_order' });
    }
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed))
      return json(422, { error: 'invalid_order', reason: 'bad_order' });
    const o = parsed as Record<string, unknown>;
    const reason = validate(o);
    if (reason !== null) return json(422, { error: 'invalid_order', reason });
    const order = o as unknown as {
      orderId: string;
      country: string;
      network: string;
      msisdn: string;
      amount: number;
    };
    calls.push({ path: '/v1/payouts', body: o });

    return exclusive(order.orderId, async () => {
      const seen = journal.get(order.orderId);
      if (seen?.state === 'accepted')
        return json(200, { outcome: 'accepted', payoutId: seen.payoutId });
      if (seen?.state === 'rejected') return json(200, { outcome: 'rejected', code: seen.code });
      if (seen === undefined) {
        if (dayTotal() + order.amount > maxDaily)
          return json(422, { error: 'invalid_order', reason: 'daily_cap' });
        journal.set(order.orderId, { state: 'sending', amount: order.amount, day: day() });
      }
      const result = await initialize(order);
      const entry = journal.get(order.orderId);
      if (entry !== undefined && result.outcome === 'accepted') {
        entry.state = 'accepted';
        if (result.payoutId !== undefined) entry.payoutId = result.payoutId;
      } else if (entry !== undefined && result.outcome === 'rejected') {
        entry.state = 'rejected';
        entry.code = result.code ?? 'rejected';
      }
      return json(200, result);
    });
  }

  async function verify(request: Request): Promise<Response> {
    const raw = await request.text();
    const denied = await authenticate(request, raw);
    if (denied !== null) return denied;
    let payoutId: unknown;
    try {
      payoutId = (JSON.parse(raw) as Record<string, unknown>).payoutId;
    } catch {
      payoutId = undefined;
    }
    if (typeof payoutId !== 'string' || !UUID.test(payoutId))
      return json(422, { error: 'invalid_order', reason: 'bad_order' });
    calls.push({ path: '/v1/payouts/verify', body: { payoutId } });
    let res: Response;
    try {
      res = await options.saspay(
        new Request(`${base}/payouts/${payoutId}/verify/`, {
          headers: { Authorization: `Bearer ${options.payoutApiKey}` },
        }),
      );
    } catch {
      return json(200, { outcome: 'unknown' });
    }
    if (res.status !== 200) return json(200, { outcome: 'unknown' });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    const obj = (typeof data.data === 'object' && data.data !== null ? data.data : data) as Record<
      string,
      unknown
    >;
    const whole = (v: unknown): number | null =>
      typeof v === 'string' && /^\d+\.00$/.test(v) ? Number(v.slice(0, -3)) : null;
    return json(200, {
      providerStatus: obj.status,
      netAmount: whole(obj.net_amount),
      requestedAmount: whole(obj.requested_amount),
      currency: obj.currency,
      flowDirection: obj.flow_direction,
    });
  }

  async function handle(request: Request): Promise<Response> {
    const { pathname } = new URL(request.url);
    const path = pathname.replace(/^\/relay/, '');
    if (path === '/healthz' && request.method === 'GET') return json(200, { ok: true });
    if (request.method !== 'POST') return json(405, { error: 'method_not_allowed' });
    if (path === '/v1/payouts') return create(request);
    if (path === '/v1/payouts/verify') return verify(request);
    return json(404, { error: 'not_found' });
  }

  return {
    handle,
    control: {
      pause(on: boolean): void {
        paused = on;
      },
      calls(): readonly RelayCall[] {
        return calls;
      },
      reset(): void {
        journal = new Map();
        calls = [];
        paused = false;
      },
    },
  };
}
