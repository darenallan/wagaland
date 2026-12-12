import { createServer } from 'node:http';
import { createFakeSaspay, FAKE_DEFAULT_API_KEY, FAKE_DEFAULT_PAYOUT_KEY } from './core.ts';
import { createFakeRelay } from './relay.ts';

/**
 * Serveur du faux SasPay (doc 08 § 10). Local uniquement : refuse de démarrer si `APP_ENV` n'est pas `local`
 * et n'écoute que sur 127.0.0.1.
 */
if ((process.env.APP_ENV ?? 'local') !== 'local') {
  process.stderr.write('fake-saspay : réservé à APP_ENV=local\n');
  process.exit(1);
}

const port = Number(process.env.FAKE_SASPAY_PORT ?? '8788');
const webhookUrl =
  process.env.FAKE_SASPAY_WEBHOOK_URL ?? 'http://localhost:8787/api/webhooks/saspay';
const envelope = process.env.FAKE_SASPAY_ENVELOPE === 'wrapped' ? 'wrapped' : 'flat';
const webhookSecret = process.env.FAKE_SASPAY_WEBHOOK_SECRET ?? 'whsec_fake_local_only';

const fake = createFakeSaspay({
  apiKey: process.env.FAKE_SASPAY_API_KEY ?? FAKE_DEFAULT_API_KEY,
  payoutApiKey: process.env.FAKE_SASPAY_PAYOUT_API_KEY ?? FAKE_DEFAULT_PAYOUT_KEY,
  webhookSecret,
  envelope,
  publicBaseUrl: `http://localhost:${String(port)}`,
  autoCompleteMs: Number(process.env.FAKE_SASPAY_AUTO_COMPLETE_MS ?? '1500'),
  deliver: async (request) =>
    fetch(webhookUrl, { method: 'POST', headers: request.headers, body: await request.text() }),
});

const payoutKey = process.env.FAKE_SASPAY_PAYOUT_API_KEY ?? FAKE_DEFAULT_PAYOUT_KEY;

// Faux relais de payout (même contrat que le relais Go), monté sous `/relay` : le Worker local l'appelle
// comme il appellerait le relais réel, derrière Cloudflare Access (en-têtes factices).
const relay = createFakeRelay({
  hmacKey: process.env.PAYOUT_ORDER_HMAC_KEY ?? 'dev-payout-order-key-local-only-0123456789abcdef',
  payoutApiKey: payoutKey,
  saspay: (request) => fake.handle(request),
  saspayBase: `http://localhost:${String(port)}/api/v1`,
});

const server = createServer((req, res) => {
  const chunks: Buffer[] = [];
  req.on('data', (c: Buffer) => chunks.push(c));
  req.on('end', () => {
    const headers = new Headers();
    for (const [k, val] of Object.entries(req.headers)) {
      if (typeof val === 'string') headers.set(k, val);
    }
    const controller = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) controller.abort();
    });
    const body = Buffer.concat(chunks);
    const request = new Request(`http://localhost:${String(port)}${req.url ?? '/'}`, {
      method: req.method ?? 'GET',
      headers,
      signal: controller.signal,
      ...(body.length > 0 && req.method !== 'GET' && req.method !== 'HEAD' ? { body } : {}),
    });
    const target = (req.url ?? '/').startsWith('/relay/') ? relay : fake;
    target
      .handle(request)
      .then(async (response) => {
        res.writeHead(response.status, Object.fromEntries(response.headers));
        res.end(Buffer.from(await response.arrayBuffer()));
      })
      .catch(() => {
        if (!res.headersSent) res.writeHead(500);
        res.end();
      });
  });
});

server.listen(port, '127.0.0.1', () => {
  process.stdout.write(
    `fake-saspay : http://localhost:${String(port)} (enveloppe ${envelope}, webhooks → ${webhookUrl})\n`,
  );
});
for (const signal of ['SIGINT', 'SIGTERM'] as const)
  process.on(signal, () => server.close(() => process.exit(0)));
