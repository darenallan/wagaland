import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetHealthCache } from '../src/modules/health/service.ts';
import { call } from './helpers.ts';

const DB_DOWN = { HYPERDRIVE: { connectionString: 'postgres://vinbet:vinbet@127.0.0.1:1/vinbet' } };

beforeEach(() => {
  resetHealthCache();
});
afterEach(() => vi.restoreAllMocks());

describe('GET /api/health', () => {
  it('Étant donné une base joignable, alors 200 {status, db, version}', async () => {
    const res = await call('/api/health', {}, { APP_VERSION: 'abc1234' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'ok', db: 'ok', version: 'abc1234' });
  });

  it('Étant donné une base arrêtée, alors 503 sans fuite d’information et un log error', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const res = await call('/api/health', {}, DB_DOWN);
    expect(res.status).toBe(503);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ status: 'degraded', db: 'down' });
    // Aucun détail interne : ni hôte, ni port, ni message d'erreur, ni version.
    expect(text).not.toMatch(/127\.0\.0\.1|ECONN|postgres|vinbet|version|password/i);

    expect(errorSpy).toHaveBeenCalled();
    const logged = JSON.parse(String(errorSpy.mock.calls[0]?.[0])) as Record<string, unknown>;
    expect(logged).toMatchObject({ level: 'error', msg: 'health.db_check_failed' });
    expect(typeof logged.requestId).toBe('string');
  });

  it('le cache court évite de rejouer SELECT 1 à chaque appel', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const ttl = { HEALTH_CACHE_TTL_MS: '60000' };
    expect((await call('/api/health', {}, { ...ttl, ...DB_DOWN })).status).toBe(503);
    // Même avec une base saine ensuite, la réponse mise en cache est resservie.
    expect((await call('/api/health', {}, ttl)).status).toBe(503);
    const checks = errorSpy.mock.calls.filter((c) =>
      String(c[0]).includes('health.db_check_failed'),
    );
    expect(checks).toHaveLength(1);
  });

  it('la limitation de débit renvoie 429 au format d’erreur unique', async () => {
    const res = await call(
      '/api/health',
      { headers: { 'cf-connecting-ip': '203.0.113.9' } },
      { HEALTH_LIMITER: { limit: () => Promise.resolve({ success: false }) } },
    );
    expect(res.status).toBe(429);
    expect(res.headers.get('Retry-After')).toBe('60');
    expect(await res.json()).toMatchObject({ error: { code: 'rate_limited' } });
  });

  it('refuse les méthodes de mutation (POST) avec un 403 d’origine ou 404', async () => {
    const res = await call('/api/health', { method: 'POST' });
    expect([403, 404]).toContain(res.status);
  });
});
