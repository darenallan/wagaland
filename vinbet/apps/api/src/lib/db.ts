import postgres from 'postgres';
import { parseBigint } from '@vinbet/shared/money';
import type { Env } from '../env.ts';

/**
 * Accès PostgreSQL (doc 02 § 4) : postgres.js, via Hyperdrive uniquement, SQL paramétré.
 * `sql.unsafe` est interdit hors migrations (règle ESLint).
 *
 * Une connexion par requête (Workers) : l'appelant la ferme avec `closeSql` dans `waitUntil`.
 */
export type Sql = ReturnType<typeof createSql>;

export function createSql(env: Pick<Env, 'HYPERDRIVE'>, options: { max?: number } = {}) {
  return postgres(env.HYPERDRIVE.connectionString, {
    max: options.max ?? 5,
    // Hyperdrive recommande de ne pas introspecter les types à chaque connexion.
    fetch_types: false,
    connect_timeout: 3,
    idle_timeout: 5,
    onnotice: () => undefined,
    types: {
      // bigint (OID 20) → number, avec ERREUR au-delà de Number.MAX_SAFE_INTEGER.
      bigint: {
        to: 20,
        from: [20],
        parse: (raw: string) => parseBigint(raw),
        serialize: (value: number | bigint | string) => String(value),
      },
    },
  });
}

export async function closeSql(sql: Sql): Promise<void> {
  try {
    await sql.end({ timeout: 1 });
  } catch {
    // La fermeture ne doit jamais faire échouer une requête.
  }
}

/** Transaction ouverte par `sql.begin(...)`. */
export type Tx = Parameters<Parameters<Sql['begin']>[1]>[0];

/** Connexion ou transaction : les helpers de requête acceptent les deux. */
export type Queryable = Sql | Tx;
