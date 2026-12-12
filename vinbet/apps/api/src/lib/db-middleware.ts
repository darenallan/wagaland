import { createMiddleware } from 'hono/factory';
import type { HonoEnv } from '../env.ts';
import { closeSql, createSql } from './db.ts';

/** Ouvre une connexion PostgreSQL pour la requête et la ferme en fin de requête (`waitUntil`). */
export const withDb = createMiddleware<HonoEnv>(async (c, next) => {
  const sql = createSql(c.env);
  c.set('sql', sql);
  try {
    await next();
  } finally {
    c.executionCtx.waitUntil(closeSql(sql));
  }
});
