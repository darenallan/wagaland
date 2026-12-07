import { describe, expect, it, vi } from 'vitest';
import { apiRequest } from './client.ts';

describe('appels de dépôt via le client API', () => {
  it('POST /api/deposits : Idempotency-Key transmise, no-store, corps JSON', async () => {
    const fetchImpl = vi.fn<typeof fetch>(() =>
      Promise.resolve(Response.json({ id: 'x' }, { status: 201 })),
    );
    await apiRequest(
      '/api/deposits',
      {
        method: 'POST',
        body: { amount: 5000 },
        idempotencyKey: '0b1d6c1e-5f6a-4a4b-9c55-1f2a3b4c5d6e',
      },
      fetchImpl,
    );
    const init = fetchImpl.mock.calls[0]?.[1];
    expect(init?.cache).toBe('no-store');
    expect((init?.headers as Record<string, string>)['Idempotency-Key']).toBe(
      '0b1d6c1e-5f6a-4a4b-9c55-1f2a3b4c5d6e',
    );
    expect(init?.body).toBe('{"amount":5000}');
  });
  it('refuse de mettre en cache un dépôt (donnée financière)', async () => {
    await expect(apiRequest('/api/deposits/x', { cache: 'default' })).rejects.toThrow(RangeError);
  });
});
