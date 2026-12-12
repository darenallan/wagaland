#!/usr/bin/env node
// `npm run check:invariants` — contrôle des invariants du grand livre (doc 07 § 6).
// Lecture SEULE (transaction en lecture seule) ; n'affiche que des identifiants, jamais de donnée
// personnelle. Code de sortie : 0 = aucun écart, 1 = au moins un écart, 2 = base injoignable.
// Les requêtes vivent dans UN seul fichier, partagé avec les tests : apps/api/src/modules/wallet/invariants.ts
// (exécuté tel quel par Node, qui supprime les types).
import postgres from 'postgres';
import { loadEnv } from './lib.mjs';
import { hasViolations, runInvariantChecks } from '../../apps/api/src/modules/wallet/invariants.ts';

const env = loadEnv();
// `--test` vise la base de test ; sinon DATABASE_URL (jamais affichée).
const url = process.argv.includes('--test') ? env.TEST_DATABASE_URL : env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL manquante : copiez .env.example vers .env');
  process.exit(2);
}

const sql = postgres(url, {
  max: 1,
  connect_timeout: 5,
  onnotice: () => undefined,
  connection: { default_transaction_read_only: 'on' },
});

let results;
try {
  results = await runInvariantChecks(sql);
} catch {
  console.error('check:invariants — base injoignable ou requête refusée.');
  process.exit(2);
} finally {
  await sql.end({ timeout: 1 });
}

for (const r of results) {
  if (r.violations.length === 0) {
    console.log(`OK    ${r.id}  ${r.label}`);
  } else {
    console.log(`ÉCART ${r.id}  ${r.label}`);
    for (const v of r.violations) console.log(`        ${v}`);
  }
}
if (hasViolations(results)) {
  console.error('check:invariants — au moins un invariant du grand livre est violé.');
  process.exit(1);
}
console.log('check:invariants — tous les invariants sont respectés.');
