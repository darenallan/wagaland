#!/usr/bin/env node
// `npm run test:e2e` : prépare l'environnement local puis lance Playwright.
//  1. crée apps/api/.dev.vars depuis l'exemple s'il manque (secrets FACTICES, ignoré par Git) ;
//  2. migre la base locale (le Worker de test lit la base `vinbet` via Hyperdrive local) ;
//  3. construit le web avec un Turnstile FACTICE (accepté seulement par une API en APP_ENV=local) ;
//  4. lance Playwright contre `wrangler dev`.
import { copyFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { ROOT, dbmate, loadEnv, run } from './lib.mjs';

const env = loadEnv();
const devVars = resolve(ROOT, 'apps/api/.dev.vars');
if (!existsSync(devVars)) copyFileSync(resolve(ROOT, 'apps/api/.dev.vars.example'), devVars);

if (!env.DATABASE_URL) {
  console.error('DATABASE_URL manquante : copiez .env.example vers .env');
  process.exit(1);
}
if (dbmate(env, env.DATABASE_URL, ['up']) !== 0) process.exit(1);

const buildEnv = { ...env, VITE_TURNSTILE_MODE: 'fake' };
if (run('npm', ['run', 'build', '-w', '@vinbet/web'], { env: buildEnv }) !== 0) process.exit(1);

process.exit(run('npm', ['run', 'test:e2e', '-w', '@vinbet/web'], { env }));
