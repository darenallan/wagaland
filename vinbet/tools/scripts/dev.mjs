#!/usr/bin/env node
// `npm run dev` : web (5173) + api (8787) + faux SasPay (8788) en parallèle.
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { ROOT, loadEnv, runAsync } from './lib.mjs';

const env = { ...loadEnv(), WRANGLER_SEND_METRICS: 'false' };
// wrangler exige que le dossier d'assets existe, même vide : le front est servi par Vite en dev.
mkdirSync(resolve(ROOT, 'apps/web/build'), { recursive: true });

const children = [
  runAsync('npm', ['run', 'dev', '-w', '@vinbet/web'], { env }),
  runAsync('npm', ['run', 'dev', '-w', '@vinbet/api'], { env }),
  // Faux SasPay (doc 08 § 10) : webhooks signés vers l'API locale, secret factice de `.dev.vars.example`.
  runAsync('npm', ['run', 'start', '-w', '@vinbet/fake-saspay'], {
    env: { ...env, APP_ENV: 'local', FAKE_SASPAY_WEBHOOK_SECRET: 'whsec_fake_local_only' },
  }),
];

let stopping = false;
function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  for (const child of children) child.kill('SIGTERM');
  setTimeout(() => process.exit(code), 500);
}
for (const child of children) child.on('exit', (code) => stop(code ?? 0));
process.on('SIGINT', () => stop(0));
process.on('SIGTERM', () => stop(0));
