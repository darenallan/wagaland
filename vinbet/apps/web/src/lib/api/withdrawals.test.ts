import { describe, expect, it, vi } from 'vitest';
import { apiRequest } from './client.ts';

describe('appels de retrait via le client API', () => {
  it('POST /api/withdrawals : Idempotency-Key transmise, no-store, aucun bénéficiaire dans le corps', async () => {
    const fetchImpl = vi.fn<typeof fetch>(() =>
      Promise.resolve(Response.json({ id: 'x' }, { status: 201 })),
    );
    const body = { amount: 5000, network: 'orange_bf', challengeId: 'c', code: '123456' };
    await apiRequest(
      '/api/withdrawals',
      { method: 'POST', body, idempotencyKey: '0b1d6c1e-5f6a-4a4b-9c55-1f2a3b4c5d6e' },
      fetchImpl,
    );
    const init = fetchImpl.mock.calls[0]?.[1];
    expect(init?.cache).toBe('no-store');
    expect((init?.headers as Record<string, string>)['Idempotency-Key']).toBe(
      '0b1d6c1e-5f6a-4a4b-9c55-1f2a3b4c5d6e',
    );
    expect(Object.keys(JSON.parse(init?.body as string) as object).sort()).toEqual([
      'amount',
      'challengeId',
      'code',
      'network',
    ]);
  });
  it('refuse de mettre en cache un retrait (donnée financière)', async () => {
    await expect(apiRequest('/api/withdrawals/x', { cache: 'default' })).rejects.toThrow(
      RangeError,
    );
  });
});
