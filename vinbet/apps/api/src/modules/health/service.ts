import type { Env } from '../../env.ts';
import { closeSql, createSql } from '../../lib/db.ts';
import type { Logger } from '../../lib/logger.ts';

export interface HealthReport {
  readonly ok: boolean;
}

const DB_TIMEOUT_MS = 2000;
const DEFAULT_CACHE_TTL_MS = 2000;

let cache: { at: number; ok: boolean } | null = null;

/** Réinitialise le cache (tests). */
export function resetHealthCache(): void {
  cache = null;
}

function cacheTtl(env: Pick<Env, 'HEALTH_CACHE_TTL_MS'>): number {
  const parsed = Number.parseInt(env.HEALTH_CACHE_TTL_MS ?? '', 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : DEFAULT_CACHE_TTL_MS;
}

/** `SELECT 1` avec délai maximal. Ne lève jamais : renvoie `false` et journalise en `error`. */
export async function checkDatabase(
  env: Pick<Env, 'HYPERDRIVE'>,
  log: Logger,
  waitUntil: (p: Promise<unknown>) => void,
): Promise<boolean> {
  const sql = createSql(env);
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('db_timeout')), DB_TIMEOUT_MS);
    });
    await Promise.race([sql`select 1 as ok`, timeout]);
    return true;
  } catch (err) {
    // Journal interne seulement : nom et code d'erreur, jamais de message SQL ni d'hôte.
    log.error('health.db_check_failed', { err });
    return false;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    waitUntil(closeSql(sql));
  }
}

/**
 * Santé avec cache très court (2 s) : un sondage répété ne se traduit pas par une requête
 * SQL à chaque appel (la base est protégée en plus de la limitation de débit).
 */
export async function getHealth(
  env: Env,
  log: Logger,
  waitUntil: (p: Promise<unknown>) => void,
): Promise<HealthReport> {
  const ttl = cacheTtl(env);
  const now = Date.now();
  if (ttl > 0 && cache !== null && now - cache.at < ttl) return { ok: cache.ok };
  const ok = await checkDatabase(env, log, waitUntil);
  cache = { at: Date.now(), ok };
  return { ok };
}
