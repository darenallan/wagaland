import { COUNTRIES, type CountryCode } from '@vinbet/shared/countries';

/**
 * Faux SasPay (doc 08 § 10) : imite UNIQUEMENT le contrat documenté dans `docs/vendor/saspay/`, jamais plus.
 * Cœur « Request → Response » sans dépendance Node : utilisé par le serveur de dev (`server.ts`, port 8788)
 * et, en processus, par les tests d'API (workerd). Les webhooks sortent par `deliver` (injecté).
 */

export interface FakeSaspayOptions {
  /** Clé PAYIN acceptée en `Authorization: Bearer` (routes d'encaissement). */
  readonly apiKey?: string;
  /** Clé PAYOUT (routes `/payouts/*` uniquement) : distincte, comme chez SasPay (doc 08 § 16). */
  readonly payoutApiKey?: string;
  readonly webhookSecret: string;
  /** `flat` (corps direct) ou `wrapped` (`{ success, data, code }`) : l'adaptateur doit accepter les deux. */
  readonly envelope?: 'flat' | 'wrapped';
  /** Envoi d'un webhook (requête signée) ; absent = aucun webhook. */
  readonly deliver?: (request: Request) => Promise<Response>;
  /** Webhook et décision automatiques N ms après la création (serveur de dev) ; `null` = jamais seul. */
  readonly autoCompleteMs?: number | null;
  /** Base publique du faux (pages `/pay/:id`). */
  readonly publicBaseUrl?: string;
  /** Durée maximale d'une réponse « qui ne vient jamais » (`fail-next timeout`). */
  readonly timeoutHangMs?: number;
  readonly now?: () => number;
}

export type PaymentStatus = 'PENDING' | 'SUCCESS' | 'FAILED' | 'CANCELLED';

export interface FakePayment {
  id: string;
  network: string;
  country: string;
  phone: string;
  amount: number;
  status: PaymentStatus;
  /** Le sort du paiement (chiffre magique) est-il arrêté ? */
  decided: boolean;
  needsOtp: boolean;
  otpConfirmed: boolean;
  awaitingPayer: boolean;
  returnUrl: string;
  depositId: string | null;
  createdAt: string;
  /** Champs renvoyés par `/verify/` ; modifiables par `set-status` pour fabriquer des anomalies. */
  requestedAmount: string;
  netAmount: string;
  debitedAmount: string;
  currency: string;
  flowDirection: string;
  externalReference: string;
  /** Payout seulement : `Idempotency-Key` de l'appel d'initialisation (notre id de retrait). */
  idempotencyKey?: string;
  /** Payout seulement : `metadata.withdrawal_id` reçu. */
  withdrawalId?: string | null;
}

interface CheckoutSession {
  id: string;
  amount: number;
  returnUrl: string;
  depositId: string | null;
  status: 'OPEN' | 'COMPLETE' | 'EXPIRED';
  transactionId: string | null;
}

interface StoredResponse {
  readonly bodyHash: string;
  readonly status: number;
  readonly body: unknown;
}

export type FailMode = 'timeout' | '500' | '429';

export interface WebhookRequest {
  readonly paymentId: string;
  readonly event?: string;
  readonly times?: number;
  readonly badSignature?: boolean;
  /** Décalage de l'horodatage signé (secondes) : 301 ⇒ rejeté, 299 ⇒ accepté. */
  readonly timestampOffsetSec?: number;
}

export interface StatusPatch {
  readonly status?: PaymentStatus;
  readonly netAmount?: string;
  readonly debitedAmount?: string;
  readonly requestedAmount?: string;
  readonly currency?: string;
  readonly flowDirection?: string;
}

export const FAKE_OTP_CODE = '123456';
export const FAKE_DEFAULT_API_KEY = 'sk_test_fake_local_only';
export const FAKE_DEFAULT_PAYOUT_KEY = 'sk_test_fake_payout_local_only';

/** Refus forcé de la prochaine initialisation de payout (pilotage : `failNextPayout`). */
export interface PayoutFailure {
  readonly status: number;
  readonly code: string;
}

/** Frais factices d'un payout : 1 % arrondi à l'inférieur (payés par le joueur, `DEDUCTED`). */
export function fakePayoutFee(amount: number): number {
  return Math.floor(amount / 100);
}

const encoder = new TextEncoder();

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function signWebhook(
  secret: string,
  timestamp: number,
  rawBody: string,
): Promise<string> {
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const mac = await crypto.subtle.sign('HMAC', key, encoder.encode(`${timestamp}.${rawBody}`));
  return Array.from(new Uint8Array(mac), (b) => b.toString(16).padStart(2, '0')).join('');
}

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => `&#${String(c.charCodeAt(0))};`);
}

const NETWORKS = COUNTRIES.flatMap((country) =>
  country.networks.map((n) => ({
    country: country.iso2,
    code: n.code,
    otpMode: n.otpMode,
    redirect: n.code === 'wave_ci' || n.code === 'wave_sn',
  })),
);

export interface FakeSaspay {
  handle(request: Request): Promise<Response>;
  readonly control: {
    /** Envoie `times` fois le webhook d'un paiement (doublons, mauvaise signature, horodatage décalé). */
    sendWebhook(request: WebhookRequest): Promise<number[]>;
    /** Plus aucun webhook automatique. */
    silence(on: boolean): void;
    /** La prochaine requête (ou les `count` suivantes) échoue. `timeout` : traitée, mais jamais répondue. */
    failNext(mode: FailMode, count?: number): void;
    setStatus(paymentId: string, patch: StatusPatch): boolean;
    payments(): readonly FakePayment[];
    /** Corps reçus par `POST /payments/softpay/` (tests : l'OTP, le téléphone, le montant…). */
    softpayBodies(): readonly unknown[];
    /** Payouts créés (un par `Idempotency-Key` : un rejeu ne crée jamais de second payout). */
    payouts(): readonly FakePayment[];
    /** Corps reçus par `POST /payouts/initialize/` (tous les appels, rejeux compris). */
    payoutBodies(): readonly unknown[];
    /** Les prochaines initialisations de payout répondent ce statut/code (rien n'est créé). */
    failNextPayout(failure: PayoutFailure, count?: number): void;
    reset(): void;
  };
}

export function createFakeSaspay(options: FakeSaspayOptions): FakeSaspay {
  const apiKey = options.apiKey ?? FAKE_DEFAULT_API_KEY;
  const payoutApiKey = options.payoutApiKey ?? FAKE_DEFAULT_PAYOUT_KEY;
  const envelope = options.envelope ?? 'flat';
  const publicBase = (options.publicBaseUrl ?? 'http://localhost:8788').replace(/\/+$/, '');
  const now = options.now ?? Date.now;
  const hangMs = options.timeoutHangMs ?? 60_000;

  let payments = new Map<string, FakePayment>();
  let sessions = new Map<string, CheckoutSession>();
  let idempotency = new Map<string, StoredResponse>();
  let bodies: unknown[] = [];
  let silenced = false;
  let failures: FailMode[] = [];
  let payoutBodies: unknown[] = [];
  let payoutFailures: PayoutFailure[] = [];

  function ok(data: unknown, status = 200): Response {
    return Response.json(envelope === 'wrapped' ? { success: true, data, code: status } : data, {
      status,
    });
  }

  function fail(status: number, code: string, message: string): Response {
    const body =
      envelope === 'wrapped'
        ? { success: false, error: { message, code }, code: status }
        : { code, message };
    return Response.json(body, { status });
  }

  function paymentView(p: FakePayment) {
    return {
      id: p.id,
      status: p.status,
      flow_direction: p.flowDirection,
      currency: p.currency,
      requested_amount: p.requestedAmount,
      net_amount: p.netAmount,
      debited_amount: p.debitedAmount,
      external_reference: p.externalReference,
      network: p.network,
      created_at: p.createdAt,
    };
  }

  // --- Sort d'un paiement (chiffres magiques, doc 08 § 10) ---
  function decide(p: FakePayment): boolean {
    if (p.decided || p.status !== 'PENDING') return false;
    if (p.needsOtp && !p.otpConfirmed) return false;
    if (p.awaitingPayer) return false;
    const digit = p.phone.slice(-1);
    if (digit === '9') return false; // PENDING indéfiniment
    p.decided = true;
    p.status = digit === '1' || digit === '2' ? 'FAILED' : 'SUCCESS';
    return true;
  }

  async function sendOne(paymentId: string, request: WebhookRequest): Promise<number> {
    if (options.deliver === undefined) return 0;
    const p = payments.get(paymentId);
    const event = request.event ?? `transaction.${(p?.status ?? 'PENDING').toLowerCase()}`;
    const rawBody = JSON.stringify({
      event,
      data: { id: paymentId, status: p?.status ?? 'PENDING' },
      timestamp: new Date(now()).toISOString(),
    });
    const timestamp = Math.floor(now() / 1000) + (request.timestampOffsetSec ?? 0);
    const signature =
      request.badSignature === true
        ? '0'.repeat(64)
        : await signWebhook(options.webhookSecret, timestamp, rawBody);
    const res = await options.deliver(
      new Request('http://fake-saspay.invalid/webhook', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Webhook-Signature': signature,
          'X-Webhook-Timestamp': String(timestamp),
          'X-Webhook-Event': event,
        },
        body: rawBody,
      }),
    );
    return res.status;
  }

  function scheduleAuto(p: FakePayment): void {
    const delay = options.autoCompleteMs;
    if (delay === undefined || delay === null) return;
    setTimeout(() => {
      if (decide(p) && !silenced) void sendOne(p.id, { paymentId: p.id }).catch(() => undefined);
    }, delay);
  }

  function pendingFailure(): FailMode | undefined {
    return failures.shift();
  }

  async function hang(signal: AbortSignal): Promise<Response> {
    return new Promise<Response>((resolve, reject) => {
      const timer = setTimeout(() => {
        resolve(fail(504, 'gateway_timeout', 'timeout'));
      }, hangMs);
      signal.addEventListener(
        'abort',
        () => {
          clearTimeout(timer);
          reject(
            signal.reason instanceof Error
              ? signal.reason
              : new DOMException('aborted', 'AbortError'),
          );
        },
        { once: true },
      );
    });
  }

  async function readJson(
    request: Request,
  ): Promise<{ text: string; json: Record<string, unknown> | null }> {
    const text = await request.text();
    try {
      const parsed: unknown = JSON.parse(text);
      const json =
        typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
          ? (parsed as Record<string, unknown>)
          : null;
      return { text, json };
    } catch {
      return { text, json: null };
    }
  }

  const str = (x: unknown): string | null => (typeof x === 'string' && x !== '' ? x : null);

  async function softpay(request: Request): Promise<Response> {
    const { text, json } = await readJson(request);
    if (json === null) return fail(400, 'invalid_json', 'JSON invalide');
    const key = request.headers.get('Idempotency-Key');
    if (key === null || key === '')
      return fail(422, 'idempotency_key_required', 'Idempotency-Key requise');
    const bodyHash = await sha256Hex(text);
    const previous = idempotency.get(key);
    if (previous !== undefined) {
      if (previous.bodyHash !== bodyHash)
        return fail(409, 'idempotency_conflict', 'Corps différent pour la même clé');
      return Response.json(previous.body, { status: previous.status });
    }

    bodies.push(json);
    const customer = (
      typeof json.customer === 'object' && json.customer !== null ? json.customer : {}
    ) as Record<string, unknown>;
    const country = str(json.country);
    const network = str(json.network);
    const phone = str(customer.phone);
    const amountText = str(json.amount);
    if (
      country === null ||
      network === null ||
      phone === null ||
      amountText === null ||
      !/^\d+\.\d{2}$/.test(amountText) ||
      json.currency !== 'XOF' ||
      str(customer.email) === null ||
      str(customer.first_name) === null ||
      str(customer.last_name) === null
    ) {
      return fail(422, 'validation_error', 'Corps invalide');
    }
    const entry = NETWORKS.find(
      (n) => n.country === (country as CountryCode) && n.code === network,
    );
    if (entry === undefined) return fail(422, 'invalid_method', 'Réseau inconnu pour ce pays');
    if (entry.otpMode === 'before_payment' && str(json.otp) === null) {
      return fail(422, 'prepayment_otp_missing', 'OTP de pré-paiement requis');
    }

    const id = crypto.randomUUID();
    const metadata =
      typeof json.metadata === 'object' && json.metadata !== null
        ? (json.metadata as Record<string, unknown>)
        : {};
    const amount = Number(amountText.split('.')[0]);
    const p: FakePayment = {
      id,
      network,
      country,
      phone,
      amount,
      status: 'PENDING',
      decided: false,
      needsOtp: entry.otpMode === 'after_push',
      otpConfirmed: false,
      awaitingPayer: entry.redirect,
      returnUrl: str(json.return_url) ?? '',
      depositId: str(metadata.deposit_id),
      createdAt: new Date(now()).toISOString(),
      requestedAmount: amountText,
      netAmount: amountText,
      debitedAmount: amountText,
      currency: 'XOF',
      flowDirection: 'INBOUND',
      externalReference: `FAKE-${id.slice(0, 8)}`,
    };
    payments.set(id, p);
    const view = {
      ...paymentView(p),
      checkout_url: entry.redirect ? `${publicBase}/pay/${id}` : '',
    };
    const stored = {
      bodyHash,
      status: 201,
      body: envelope === 'wrapped' ? { success: true, data: view, code: 201 } : view,
    };
    idempotency.set(key, stored);
    scheduleAuto(p);

    const mode = pendingFailure();
    if (mode === 'timeout') return hang(request.signal);
    return Response.json(stored.body, { status: 201 });
  }

  // --- Payouts (doc 08 § 16) : clé PAYOUT, `Idempotency-Key`, chiffre magique du bénéficiaire ---
  // 0 : succès · 1 : échec côté réseau (FAILED) · 2 : refus définitif à l'initialisation (solde) · 9 : PENDING sans fin.
  async function payoutInitialize(request: Request): Promise<Response> {
    const { text, json } = await readJson(request);
    payoutBodies.push(json ?? text);
    const forced = payoutFailures.shift();
    if (forced !== undefined) return fail(forced.status, forced.code, 'Échec simulé');
    if (json === null) return fail(400, 'invalid_json', 'JSON invalide');
    const key = request.headers.get('Idempotency-Key');
    if (key === null || key === '')
      return fail(422, 'idempotency_key_required', 'Idempotency-Key requise');
    const bodyHash = await sha256Hex(text);
    const previous = idempotency.get(`payout:${key}`);
    if (previous !== undefined) {
      if (previous.bodyHash !== bodyHash)
        return fail(409, 'idempotency_conflict', 'Corps différent pour la même clé');
      return Response.json(previous.body, { status: previous.status });
    }

    const recipient = (
      typeof json.recipient === 'object' && json.recipient !== null ? json.recipient : {}
    ) as Record<string, unknown>;
    const customer = (
      typeof json.customer === 'object' && json.customer !== null ? json.customer : {}
    ) as Record<string, unknown>;
    const country = str(json.country);
    const network = str(json.method);
    const msisdn = str(recipient.msisdn);
    const amountText = str(json.amount);
    if (
      country === null ||
      network === null ||
      msisdn === null ||
      amountText === null ||
      !/^\d+\.\d{2}$/.test(amountText) ||
      json.currency !== 'XOF' ||
      json.fee_charge_mode !== 'DEDUCTED' ||
      str(customer.email) === null
    ) {
      return fail(422, 'validation_error', 'Corps invalide');
    }
    const entry = NETWORKS.find(
      (n) => n.country === (country as CountryCode) && n.code === network,
    );
    if (entry === undefined) return fail(422, 'invalid_method', 'Réseau inconnu pour ce pays');

    if (msisdn.endsWith('2')) {
      // Refus définitif : aucun payout n'existe ; la réponse est mémorisée comme toute réponse idempotente.
      const rejected = {
        bodyHash,
        status: 422,
        body:
          envelope === 'wrapped'
            ? {
                success: false,
                error: { message: 'Solde insuffisant', code: 'insufficient_balance' },
                code: 422,
              }
            : { code: 'insufficient_balance', message: 'Solde insuffisant' },
      };
      idempotency.set(`payout:${key}`, rejected);
      return Response.json(rejected.body, { status: 422 });
    }

    const amount = Number(amountText.split('.')[0]);
    const fee = fakePayoutFee(amount);
    const id = crypto.randomUUID();
    const metadata =
      typeof json.metadata === 'object' && json.metadata !== null
        ? (json.metadata as Record<string, unknown>)
        : {};
    const p: FakePayment = {
      id,
      network,
      country,
      phone: msisdn,
      amount,
      status: 'PENDING',
      decided: false,
      needsOtp: false,
      otpConfirmed: false,
      awaitingPayer: false,
      returnUrl: '',
      depositId: null,
      createdAt: new Date(now()).toISOString(),
      requestedAmount: amountText,
      netAmount: `${String(amount - fee)}.00`,
      debitedAmount: amountText,
      currency: 'XOF',
      flowDirection: 'OUTBOUND',
      externalReference: `FAKE-${id.slice(0, 8)}`,
      idempotencyKey: key,
      withdrawalId: str(metadata.withdrawal_id),
    };
    payments.set(id, p);
    const view = { ...paymentView(p), fee_charge_mode: 'DEDUCTED' };
    const stored = {
      bodyHash,
      status: 201,
      body: envelope === 'wrapped' ? { success: true, data: view, code: 201 } : view,
    };
    idempotency.set(`payout:${key}`, stored);
    scheduleAuto(p);

    // « timeout » : le payout EXISTE mais la réponse ne vient jamais (le cas dangereux du doc 08 § 22).
    const mode = pendingFailure();
    if (mode === 'timeout') return hang(request.signal);
    return Response.json(stored.body, { status: 201 });
  }

  function payoutVerify(id: string): Response {
    const p = payments.get(id);
    // Un payout se reconnaît à sa clé d'idempotence (le sens peut être falsifié par `set-status`).
    if (p?.idempotencyKey === undefined) return fail(404, 'not_found', 'Payout introuvable');
    decide(p);
    return ok(paymentView(p));
  }

  function verify(id: string): Response {
    const p = payments.get(id);
    if (p === undefined) return fail(404, 'not_found', 'Paiement introuvable');
    decide(p);
    return ok(paymentView(p));
  }

  async function confirmOtp(request: Request, id: string): Promise<Response> {
    const p = payments.get(id);
    if (p === undefined) return fail(404, 'not_found', 'Paiement introuvable');
    const { json } = await readJson(request);
    if (!p.needsOtp) return fail(422, 'otp_not_required', "Ce paiement n'attend pas de code");
    if (json?.otp !== FAKE_OTP_CODE) return fail(422, 'otp_confirmation_failed', 'Code incorrect');
    p.otpConfirmed = true;
    scheduleAuto(p);
    return ok({ id: p.id, status: p.status });
  }

  async function createSession(request: Request): Promise<Response> {
    const { json } = await readJson(request);
    const amountText = str(json?.amount);
    if (
      json === null ||
      amountText === null ||
      !/^\d+\.\d{2}$/.test(amountText) ||
      str(json.return_url) === null
    ) {
      return fail(422, 'validation_error', 'Corps invalide');
    }
    const metadata =
      typeof json.metadata === 'object' && json.metadata !== null
        ? (json.metadata as Record<string, unknown>)
        : {};
    const id = crypto.randomUUID();
    sessions.set(id, {
      id,
      amount: Number(amountText.split('.')[0]),
      returnUrl: str(json.return_url) ?? '',
      depositId: str(metadata.deposit_id),
      status: 'OPEN',
      transactionId: null,
    });
    return ok({ id, checkout_url: `${publicBase}/pay/${id}` }, 201);
  }

  function sessionStatus(id: string): Response {
    const s = sessions.get(id);
    if (s === undefined) return fail(404, 'not_found', 'Session introuvable');
    const tx = s.transactionId === null ? undefined : payments.get(s.transactionId);
    return ok({
      status: s.status,
      transaction_id: s.transactionId,
      transaction_status: tx?.status ?? null,
    });
  }

  function transactions(url: URL): Response {
    const since = url.searchParams.get('created_at__gte');
    const direction = url.searchParams.get('flow_direction');
    const size = Math.min(200, Math.max(1, Number(url.searchParams.get('page_size') ?? '200')));
    const offset = Number(url.searchParams.get('cursor') ?? '0');
    const rows = [...payments.values()].filter(
      (p) =>
        (direction === null || p.flowDirection === direction) &&
        (since === null || Date.parse(p.createdAt) >= Date.parse(since)),
    );
    // La liste reflète le sort final des paiements, comme /verify/ (le faux « fait avancer le monde » à la lecture).
    for (const p of rows) decide(p);
    const page = rows.slice(offset, offset + size).map(paymentView);
    const next =
      offset + size < rows.length
        ? `${publicBase}/api/v1/transactions/?cursor=${String(offset + size)}&page_size=${String(size)}`
        : null;
    return ok({ results: page, next });
  }

  function networks(): Response {
    return ok({
      results: [...new Set(NETWORKS.map((n) => n.code))].map((code) => ({ code, is_active: true })),
      next: null,
    });
  }

  function myRates(): Response {
    return ok(
      NETWORKS.map((n) => ({
        country_code: n.country,
        network_code: n.code,
        payin: {
          available: true,
          otp_required: n.otpMode === 'before_payment',
          otp_instructions:
            n.otpMode === 'before_payment'
              ? 'Composez le code USSD de votre opérateur (factice).'
              : null,
          tiers: [{ min_amount: '1000.00', max_amount: '2000000.00' }],
        },
        // Frais de payout du faux : 1 % retiré du montant (cf. `fakePayoutFee`).
        payout: {
          available: true,
          otp_required: false,
          otp_instructions: '',
          tiers: [
            {
              min_amount: '0.00',
              max_amount: '1000000.00',
              currency: 'XOF',
              percent: '1.000',
              fixed: '0.00',
              floor_amount: null,
              cap_amount: null,
              fee_charge_mode: 'DEDUCTED',
            },
          ],
        },
      })),
    );
  }

  function payPage(id: string): Response {
    const p = payments.get(id);
    const s = sessions.get(id);
    if (p === undefined && s === undefined) return new Response('Introuvable', { status: 404 });
    const amount = p?.amount ?? s?.amount ?? 0;
    const html = `<!doctype html><meta charset="utf-8"><title>Faux SasPay</title>
<h1>Faux SasPay — paiement de ${String(amount)} XOF</h1>
<p>Page de test locale : aucune somme réelle n'est débitée. Des frais de l'opérateur pourraient s'ajouter.</p>
<form method="post" action="/pay/${escapeHtml(id)}/complete">
<button name="outcome" value="pay">Payer</button>
<button name="outcome" value="cancel">Annuler</button>
</form>`;
    return new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
  }

  function payComplete(id: string, form: URLSearchParams): Response {
    const p = payments.get(id);
    const s = sessions.get(id);
    if (p === undefined && s === undefined) return new Response('Introuvable', { status: 404 });
    let returnUrl = '';
    let target: FakePayment | undefined = p;
    if (p !== undefined) {
      returnUrl = p.returnUrl;
      p.awaitingPayer = false;
      if (form.get('outcome') === 'cancel') {
        p.decided = true;
        p.status = 'CANCELLED';
      } else {
        decide(p);
      }
    } else if (s !== undefined) {
      returnUrl = s.returnUrl;
      if (form.get('outcome') === 'cancel') {
        s.status = 'EXPIRED';
      } else {
        const tid = crypto.randomUUID();
        target = {
          id: tid,
          network: 'checkout',
          country: '',
          phone: '0',
          amount: s.amount,
          status: 'SUCCESS',
          decided: true,
          needsOtp: false,
          otpConfirmed: false,
          awaitingPayer: false,
          returnUrl,
          depositId: s.depositId,
          createdAt: new Date(now()).toISOString(),
          requestedAmount: `${String(s.amount)}.00`,
          netAmount: `${String(s.amount)}.00`,
          debitedAmount: `${String(s.amount)}.00`,
          currency: 'XOF',
          flowDirection: 'INBOUND',
          externalReference: `FAKE-${tid.slice(0, 8)}`,
        };
        payments.set(tid, target);
        s.status = 'COMPLETE';
        s.transactionId = tid;
      }
    }
    if (target !== undefined && target.decided && !silenced)
      void sendOne(target.id, { paymentId: target.id }).catch(() => undefined);
    return new Response(null, {
      status: 303,
      headers: { Location: returnUrl === '' ? '/' : returnUrl },
    });
  }

  async function handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method;

    // --- Pilotage (hors contrat SasPay) ---
    if (path.startsWith('/_fake/')) return control_(request, path);

    // Les navigateurs réclament toujours une icône : on évite une 404 bruyante dans la console.
    if (path === '/favicon.ico') return new Response(null, { status: 204 });

    // --- Pages hébergées simulées ---
    const pay = /^\/pay\/([0-9a-f-]{36})(\/complete)?$/.exec(path);
    if (pay) {
      const id = pay[1] ?? '';
      if (pay[2] === undefined && method === 'GET') return payPage(id);
      if (pay[2] !== undefined && method === 'POST')
        return payComplete(id, new URLSearchParams(await request.text()));
      return new Response('Méthode non autorisée', { status: 405 });
    }

    if (!path.startsWith('/api/v1/')) return fail(404, 'not_found', 'Route inconnue');
    // Deux clés étanches : PAYIN pour tout sauf `/payouts/*`, PAYOUT pour `/payouts/*` seulement.
    const expectedKey = path.startsWith('/api/v1/payouts/') ? payoutApiKey : apiKey;
    if (request.headers.get('Authorization') !== `Bearer ${expectedKey}`) {
      return fail(401, 'authentication_failed', 'Clé invalide');
    }

    const mode = failures[0];
    if (mode === '500' || mode === '429') {
      failures.shift();
      return fail(
        mode === '500' ? 500 : 429,
        mode === '500' ? 'server_error' : 'rate_limited',
        'Échec simulé',
      );
    }

    const route = path.slice('/api/v1'.length);
    if (method === 'POST' && route === '/payouts/initialize/') return payoutInitialize(request);
    const payoutVerifyMatch = /^\/payouts\/([0-9a-f-]{36})\/verify\/$/.exec(route);
    if (method === 'GET' && payoutVerifyMatch) return payoutVerify(payoutVerifyMatch[1] ?? '');
    if (method === 'GET' && route === '/networks/') return networks();
    if (method === 'GET' && route === '/pricing/my-rates/') return myRates();
    if (method === 'POST' && route === '/payments/softpay/') return softpay(request);
    const verifyMatch = /^\/payments\/([0-9a-f-]{36})\/verify\/$/.exec(route);
    if (method === 'GET' && verifyMatch) return verify(verifyMatch[1] ?? '');
    const otpMatch = /^\/payments\/([0-9a-f-]{36})\/confirm-otp\/$/.exec(route);
    if (method === 'POST' && otpMatch) return confirmOtp(request, otpMatch[1] ?? '');
    if (method === 'POST' && route === '/checkout-sessions/') return createSession(request);
    const sessionMatch = /^\/checkout-sessions\/([0-9a-f-]{36})\/status\/$/.exec(route);
    if (method === 'GET' && sessionMatch) return sessionStatus(sessionMatch[1] ?? '');
    if (method === 'GET' && route === '/transactions/') return transactions(url);
    return fail(404, 'not_found', 'Route inconnue');
  }

  const control = {
    async sendWebhook(request: WebhookRequest): Promise<number[]> {
      const out: number[] = [];
      for (let i = 0; i < (request.times ?? 1); i += 1) {
        const p = payments.get(request.paymentId);
        if (p !== undefined) decide(p);
        out.push(await sendOne(request.paymentId, request));
      }
      return out;
    },
    silence(on: boolean): void {
      silenced = on;
    },
    failNext(mode: FailMode, count = 1): void {
      for (let i = 0; i < count; i += 1) failures.push(mode);
    },
    setStatus(paymentId: string, patch: StatusPatch): boolean {
      const p = payments.get(paymentId);
      if (p === undefined) return false;
      if (patch.status !== undefined) {
        p.status = patch.status;
        p.decided = true;
      }
      if (patch.netAmount !== undefined) p.netAmount = patch.netAmount;
      if (patch.debitedAmount !== undefined) p.debitedAmount = patch.debitedAmount;
      if (patch.requestedAmount !== undefined) p.requestedAmount = patch.requestedAmount;
      if (patch.currency !== undefined) p.currency = patch.currency;
      if (patch.flowDirection !== undefined) p.flowDirection = patch.flowDirection;
      return true;
    },
    payments(): readonly FakePayment[] {
      return [...payments.values()];
    },
    softpayBodies(): readonly unknown[] {
      return bodies;
    },
    payouts(): readonly FakePayment[] {
      return [...payments.values()].filter((p) => p.idempotencyKey !== undefined);
    },
    payoutBodies(): readonly unknown[] {
      return payoutBodies;
    },
    failNextPayout(failure: PayoutFailure, count = 1): void {
      for (let i = 0; i < count; i += 1) payoutFailures.push(failure);
    },
    reset(): void {
      payments = new Map();
      sessions = new Map();
      idempotency = new Map();
      bodies = [];
      silenced = false;
      failures = [];
      payoutBodies = [];
      payoutFailures = [];
    },
  };

  async function control_(request: Request, path: string): Promise<Response> {
    const { json } = request.method === 'POST' ? await readJson(request) : { json: null };
    const body = json ?? {};
    switch (path) {
      case '/_fake/webhook': {
        const paymentId = str(body.paymentId);
        if (paymentId === null)
          return Response.json({ error: 'paymentId requis' }, { status: 400 });
        const req: WebhookRequest = {
          paymentId,
          ...(str(body.event) === null ? {} : { event: str(body.event) ?? '' }),
          ...(typeof body.times === 'number' ? { times: body.times } : {}),
          ...(body.badSignature === true ? { badSignature: true } : {}),
          ...(typeof body.timestampOffsetSec === 'number'
            ? { timestampOffsetSec: body.timestampOffsetSec }
            : {}),
        };
        return Response.json({ statuses: await control.sendWebhook(req) });
      }
      case '/_fake/silence':
        control.silence(body.on !== false);
        return Response.json({ silenced });
      case '/_fake/fail-next': {
        const mode = str(body.mode);
        if (mode !== 'timeout' && mode !== '500' && mode !== '429') {
          return Response.json({ error: 'mode : timeout | 500 | 429' }, { status: 400 });
        }
        control.failNext(mode, typeof body.count === 'number' ? body.count : 1);
        return Response.json({ queued: failures.length });
      }
      case '/_fake/fail-next-payout': {
        const status = typeof body.status === 'number' ? body.status : null;
        const code = str(body.code);
        if (status === null || code === null)
          return Response.json({ error: 'status (nombre) et code requis' }, { status: 400 });
        control.failNextPayout({ status, code }, typeof body.count === 'number' ? body.count : 1);
        return Response.json({ queued: payoutFailures.length });
      }
      case '/_fake/payouts':
        return Response.json({ payouts: control.payouts() });
      case '/_fake/set-status': {
        const paymentId = str(body.paymentId);
        if (paymentId === null)
          return Response.json({ error: 'paymentId requis' }, { status: 400 });
        const status = str(body.status);
        const patch: StatusPatch = {
          ...(status === 'PENDING' ||
          status === 'SUCCESS' ||
          status === 'FAILED' ||
          status === 'CANCELLED'
            ? { status }
            : {}),
          ...(str(body.netAmount) === null ? {} : { netAmount: str(body.netAmount) ?? '' }),
          ...(str(body.currency) === null ? {} : { currency: str(body.currency) ?? '' }),
          ...(str(body.flowDirection) === null
            ? {}
            : { flowDirection: str(body.flowDirection) ?? '' }),
        };
        return Response.json({ updated: control.setStatus(paymentId, patch) });
      }
      case '/_fake/reset':
        control.reset();
        return Response.json({ reset: true });
      case '/_fake/payments':
        return Response.json({ payments: control.payments() });
      default:
        return Response.json({ error: 'inconnu' }, { status: 404 });
    }
  }

  return { handle, control };
}
