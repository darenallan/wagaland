import { describe, expect, it, vi } from 'vitest';
import { apiRequest } from './client.ts';

function ok(body: unknown): Response {
  return new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });
}

describe('cache du client API (DF-32)', () => {
  it('no-store par défaut sur toute route', async () => {
    const fetchMock = vi.fn().mockResolvedValue(ok({}));
    await apiRequest('/api/me', {}, fetchMock);
    expect((fetchMock.mock.calls[0] as [string, RequestInit])[1].cache).toBe('no-store');
  });

  it('autorise le cache par défaut uniquement pour le catalogue public', async () => {
    const fetchMock = vi.fn().mockImplementation(() => Promise.resolve(ok({ items: [] })));
    await apiRequest('/api/games', { cache: 'default' }, fetchMock);
    await apiRequest('/api/games/envol', { cache: 'default' }, fetchMock);
    expect((fetchMock.mock.calls[0] as [string, RequestInit])[1].cache).toBe('default');
    expect((fetchMock.mock.calls[1] as [string, RequestInit])[1].cache).toBe('default');
  });

  it.each([
    '/api/me',
    '/api/wallet',
    '/api/gamesx',
    '/api/games/../me',
    '/api/games/x?y=1',
    // L7 : règles, paris, parties ouvertes, graines et manches ne sont JAMAIS cacheables (correspondance exacte).
    '/api/games/x/rules',
    '/api/games/x/bets',
    '/api/games/x/bets/open',
    '/api/games/x/rounds',
    '/api/games/x/rounds/y',
    '/api/seeds/current',
  ])('refuse le cache pour %s', async (path) => {
    const fetchMock = vi.fn();
    await expect(apiRequest(path, { cache: 'default' }, fetchMock)).rejects.toThrow(RangeError);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
