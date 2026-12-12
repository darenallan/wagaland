#!/usr/bin/env node
// `npm run test:e2e` : prépare l'environnement local puis lance Playwright.
//  1. crée apps/api/.dev.vars depuis l'exemple s'il manque (secrets FACTICES, ignoré par Git) ;
//  2. migre la base locale (le Worker de test lit la base `vinbet` via Hyperdrive local) ;
//  3. construit le web avec un Turnstile FACTICE (accepté seulement par une API en APP_ENV=local) ;
//  4. lance Playwright contre `wrangler dev`.
import { appendFileSync, copyFileSync, existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ROOT, dbmate, loadEnv, run } from './lib.mjs';

const env = loadEnv();
const devVars = resolve(ROOT, 'apps/api/.dev.vars');
const devVarsExample = resolve(ROOT, 'apps/api/.dev.vars.example');
if (!existsSync(devVars)) copyFileSync(devVarsExample, devVars);
// Un .dev.vars plus ancien peut manquer des clés factices ajoutées depuis (ex. SasPay, L4) : on les complète.
const present = new Set(
  readFileSync(devVars, 'utf8')
    .split('\n')
    .map((line) => /^([A-Z0-9_]+)=/.exec(line)?.[1])
    .filter(Boolean),
);
for (const line of readFileSync(devVarsExample, 'utf8').split('\n')) {
  const key = /^([A-Z0-9_]+)=/.exec(line)?.[1];
  if (key && !present.has(key)) appendFileSync(devVars, `${line}\n`);
}

if (!env.DATABASE_URL) {
  console.error('DATABASE_URL manquante : copiez .env.example vers .env');
  process.exit(1);
}
if (dbmate(env, env.DATABASE_URL, ['up']) !== 0) process.exit(1);

const buildEnv = { ...env, VITE_TURNSTILE_MODE: 'fake' };
if (run('npm', ['run', 'build', '-w', '@vinbet/web'], { env: buildEnv }) !== 0) process.exit(1);

process.exit(run('npm', ['run', 'test:e2e', '-w', '@vinbet/web'], { env }));
