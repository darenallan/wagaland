// Utilitaires communs aux scripts du dépôt (Node ≥ 22, aucune dépendance).
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

/** Charge `.env` (sinon `.env.example`, qui ne contient que des valeurs locales factices). */
export function loadEnv() {
  const file = [resolve(ROOT, '.env'), resolve(ROOT, '.env.example')].find((f) => existsSync(f));
  const values = {};
  if (file) {
    for (const line of readFileSync(file, 'utf8').split('\n')) {
      const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
      if (m && !line.trim().startsWith('#')) values[m[1]] = m[2];
    }
  }
  // L'environnement du shell prime sur le fichier.
  return {
    ...values,
    ...Object.fromEntries(Object.entries(process.env).filter(([, v]) => v !== undefined)),
  };
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]', 'db']);

/** Garde-fou : les commandes destructrices (drop, reset) ne visent QUE une base locale. */
export function assertLocalDatabase(url) {
  const host = new URL(url).hostname;
  if (!LOCAL_HOSTS.has(host)) {
    console.error(
      `Refus : « ${host} » n'est pas une base locale. Cette commande est réservée au développement local.`,
    );
    process.exit(1);
  }
}

export function run(cmd, args, options = {}) {
  const res = spawnSync(cmd, args, { stdio: 'inherit', cwd: ROOT, ...options });
  if (res.error) throw res.error;
  return res.status ?? 1;
}

export function runAsync(cmd, args, options = {}) {
  return spawn(cmd, args, { stdio: 'inherit', cwd: ROOT, ...options });
}

export function dbmate(env, url, args) {
  return run(
    'npx',
    ['--no-install', 'dbmate', '--migrations-dir', 'db/migrations', '--no-dump-schema', ...args],
    {
      env: { ...env, DATABASE_URL: url },
    },
  );
}
