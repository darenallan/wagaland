#!/usr/bin/env node
// `npm run test` : migre la base de test `vinbet_test` puis lance les tests de chaque workspace.
// Les tests d'API tournent sur une VRAIE base PostgreSQL, jamais sur des mocks de SQL (doc 02 § 9).
import postgres from 'postgres';
import { assertLocalDatabase, dbmate, loadEnv, run } from './lib.mjs';

const env = loadEnv();
const url = env.TEST_DATABASE_URL;
if (!url) {
  console.error('TEST_DATABASE_URL manquante : copiez .env.example vers .env');
  process.exit(1);
}
assertLocalDatabase(url);

// Joignabilité explicite : un message clair vaut mieux qu'une pile de connexion refusée.
const probe = postgres(url, { max: 1, connect_timeout: 3, onnotice: () => undefined });
try {
  await probe`select 1`;
} catch {
  console.error(
    'Base de test injoignable. Démarrez PostgreSQL :\n  docker compose up -d db\n  (sans Docker : tools/scripts/pg-local.sh start)',
  );
  process.exit(1);
} finally {
  await probe.end({ timeout: 1 });
}

if (dbmate(env, url, ['up']) !== 0) process.exit(1);

const status = run('npm', ['run', 'test', '--workspaces', '--if-present'], {
  env: { ...env, TEST_DATABASE_URL: url },
});
process.exit(status);
