import { describe, expect, it, vi } from 'vitest';
import { apiRequest } from './client.ts';

function ok(body: unknown): Response {
  return new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });
}

/** DF-32 : aucune donnée financière dans un cache navigateur. */
describe('portefeuille — aucun cache (DF-32)', () => {
  it.each(['/api/wallet', '/api/wallet/transactions', '/api/wallet/transactions?cursor=MTI'])(
    '%s part en no-store',
    async (path) => {
      const fetchMock = vi.fn().mockResolvedValue(ok({}));
      await apiRequest(path, {}, fetchMock);
      expect((fetchMock.mock.calls[0] as [string, RequestInit])[1].cache).toBe('no-store');
    },
  );

  it.each(['/api/wallet', '/api/wallet/transactions'])(
    'le cache par défaut est refusé pour %s',
    async (path) => {
      const fetchMock = vi.fn();
      await expect(apiRequest(path, { cache: 'default' }, fetchMock)).rejects.toThrow(RangeError);
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );
});
