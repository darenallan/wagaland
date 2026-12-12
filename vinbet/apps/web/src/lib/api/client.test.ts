import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiClientError, apiRequest, setUnauthenticatedHandler } from './client.ts';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

afterEach(() => setUnauthenticatedHandler(null));

describe('apiRequest', () => {
  it('renvoie la ressource directement (sans enveloppe)', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ status: 'ok' }));
    await expect(apiRequest('/api/health', {}, fetchMock)).resolves.toEqual({ status: 'ok' });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/health');
    expect(init.cache).toBe('no-store');
    expect(init.credentials).toBe('same-origin');
  });

  it('refuse un chemin hors /api/', async () => {
    await expect(apiRequest('https://evil.example/x', {}, vi.fn())).rejects.toThrow(RangeError);
  });

  it('envoie le corps JSON et la clé d’idempotence', async () => {
    const fetchMock = vi.fn().mockResolvedValue(jsonResponse({ id: '1' }, 201));
    await apiRequest(
      '/api/deposits',
      { method: 'POST', body: { amount: 5000 }, idempotencyKey: 'k-1' },
      fetchMock,
    );
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.method).toBe('POST');
    expect(init.body).toBe('{"amount":5000}');
    expect(init.headers).toMatchObject({
      'Content-Type': 'application/json',
      'Idempotency-Key': 'k-1',
    });
  });

  it('traduit le format d’erreur unique en ApiClientError', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      jsonResponse(
        {
          error: { code: 'rate_limited', message: 'Trop de tentatives.', details: { retry: 60 } },
        },
        429,
      ),
    );
    const err = await apiRequest('/api/x', {}, fetchMock).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiClientError);
    expect(err).toMatchObject({ status: 429, code: 'rate_limited', details: { retry: 60 } });
  });

  it('ignore un code d’erreur inconnu et renvoie une erreur générique', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValue(jsonResponse({ error: { code: 'pirate', message: 'x' } }, 400));
    await expect(apiRequest('/api/x', {}, fetchMock)).rejects.toMatchObject({
      code: 'unknown_error',
    });
  });

  it('gère un échec réseau', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new TypeError('failed'));
    await expect(apiRequest('/api/x', {}, fetchMock)).rejects.toMatchObject({
      code: 'network_error',
      status: 0,
    });
  });

  it('déclenche la redirection sur 401, sauf demande contraire', async () => {
    const handler = vi.fn();
    setUnauthenticatedHandler(handler);
    const fetchMock = vi
      .fn()
      .mockImplementation(() =>
        Promise.resolve(
          jsonResponse({ error: { code: 'unauthenticated', message: 'Connectez-vous.' } }, 401),
        ),
      );
    await apiRequest('/api/me', {}, fetchMock).catch(() => undefined);
    expect(handler).toHaveBeenCalledTimes(1);
    await apiRequest('/api/me', { skipAuthRedirect: true }, fetchMock).catch(() => undefined);
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it('204 renvoie undefined', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    await expect(
      apiRequest('/api/auth/logout', { method: 'POST' }, fetchMock),
    ).resolves.toBeUndefined();
  });
});
