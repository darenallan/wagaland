#!/usr/bin/env node
// `npm run withdrawals -- list|approve|reject` — approbation MANUELLE des retraits (doc 08 § 20, W-7), jusqu'au back-office (L8).
//
//   node tools/scripts/withdrawals.mjs list
//   node tools/scripts/withdrawals.mjs approve <id> --by <nom>
//   node tools/scripts/withdrawals.mjs reject  <id> --by <nom> --reason <texte court>
//
// Aucun UPDATE libre : le script appelle les MÊMES fonctions que l'API (apps/api/src/modules/withdrawals/admin.ts,
// exécutées telles quelles par Node, qui supprime les types) : mêmes transitions, mêmes écritures du grand livre
// (`postEntry`), même audit (le nom `--by` y est inscrit). Il refuse tout retrait qui n'est pas `HELD`.
// L'approbation n'envoie rien elle-même : le cron `*/5` (outbox) met l'ordre en file dans les 5 minutes.
// Sortie : identifiants, montants et numéros MASQUÉS seulement. Code de sortie : 0 ok, 1 refus, 2 usage ou base injoignable.
import { maskE164 } from '../../packages/shared/src/phone.ts';
import {
  approveWithdrawal,
  rejectWithdrawal,
  WithdrawalStateError,
} from '../../apps/api/src/modules/withdrawals/admin.ts';
import { createSql } from '../../apps/api/src/lib/db.ts';
import { loadEnv } from './lib.mjs';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function usage() {
  console.error(
    'usage : withdrawals.mjs list | approve <id> --by <nom> | reject <id> --by <nom> --reason <texte>',
  );
  process.exit(2);
}

function option(args, name) {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

const [command, ...rest] = process.argv.slice(2);
if (command !== 'list' && command !== 'approve' && command !== 'reject') usage();

const env = loadEnv();
const url = env.DATABASE_URL;
if (!url) {
  console.error('DATABASE_URL manquante : copiez .env.example vers .env');
  process.exit(2);
}
const sql = createSql({ HYPERDRIVE: { connectionString: url } }, { max: 1 });

try {
  if (command === 'list') {
    const rows = await sql`
      SELECT id, amount, network, beneficiary_phone,
             floor(extract(epoch FROM now() - created_at) / 60)::int AS age_minutes
        FROM withdrawals WHERE status = 'HELD' ORDER BY created_at LIMIT 100`;
    if (rows.length === 0) console.log('Aucun retrait en attente.');
    for (const r of rows) {
      console.log(
        `${r.id}  ${String(r.amount).padStart(9)} XOF  ${r.network.padEnd(14)} ${maskE164(r.beneficiary_phone)}  ${String(r.age_minutes)} min`,
      );
    }
  } else {
    const id = rest[0];
    const by = option(rest, '--by');
    if (!id || !UUID.test(id) || !by) usage();
    try {
      if (command === 'approve') {
        await approveWithdrawal(sql, id, by);
        console.log(
          `Retrait ${id} approuvé par ${by} : l'ordre part au prochain passage du cron (≤ 5 min).`,
        );
      } else {
        const reason = option(rest, '--reason');
        if (!reason) usage();
        await rejectWithdrawal(sql, id, by, reason);
        console.log(`Retrait ${id} refusé par ${by} : l'argent est rendu au joueur.`);
      }
    } catch (err) {
      if (err instanceof WithdrawalStateError) {
        console.error(`Refusé : ${err.message} (seul un retrait HELD peut être traité).`);
        process.exit(1);
      }
      console.error(`Refusé : ${err instanceof Error ? err.message : 'erreur inconnue'}`);
      process.exit(1);
    }
  }
} catch {
  console.error('withdrawals — base injoignable ou requête refusée.');
  process.exit(2);
} finally {
  await sql.end({ timeout: 1 });
}
