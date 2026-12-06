#!/usr/bin/env node
// Migrations et données de dev : `npm run db:migrate | db:rollback | db:new <nom> | db:seed | db:reset`.
import { readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import postgres from 'postgres';
import { ROOT, assertLocalDatabase, dbmate, loadEnv } from './lib.mjs';

const env = loadEnv();
const url = env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL manquante : copiez .env.example vers .env');
  process.exit(1);
}

async function seed() {
  assertLocalDatabase(url);
  const dir = resolve(ROOT, 'db/seed');
  const files = readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort();
  if (files.length === 0) {
    console.log(
      'db:seed — aucun fichier dans db/seed/ (les jeux arrivent en L2, les comptes de test avec L1).',
    );
    return;
  }
  const sql = postgres(url, { max: 1, onnotice: () => undefined });
  try {
    for (const file of files) {
      await sql.file(resolve(dir, file)); // seeds de dev : fichiers du dépôt, jamais d'entrée utilisateur
      console.log(`db:seed — ${file}`);
    }
  } finally {
    await sql.end({ timeout: 1 });
  }
}

const [command, ...rest] = process.argv.slice(2);
let status = 0;
switch (command) {
  case 'up':
    status = dbmate(env, url, ['up']);
    break;
  case 'rollback':
    status = dbmate(env, url, ['rollback']);
    break;
  case 'new':
    if (!rest[0] || !/^[a-z0-9_]+$/.test(rest[0])) {
      console.error('Usage : npm run db:new <nom_en_snake_case>');
      process.exit(2);
    }
    status = dbmate(env, url, ['new', rest[0]]);
    break;
  case 'seed':
    await seed();
    break;
  case 'reset':
    assertLocalDatabase(url);
    status = dbmate(env, url, ['drop']) || dbmate(env, url, ['up']);
    if (status === 0) await seed();
    break;
  default:
    console.error('Usage : db.mjs up | rollback | new <nom> | seed | reset');
    process.exit(2);
}
process.exit(status);
