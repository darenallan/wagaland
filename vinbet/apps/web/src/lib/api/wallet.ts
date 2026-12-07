import type { Wallet, WalletTransactionsResponse } from '@vinbet/shared/schemas';
import { apiRequest } from './client.ts';

/**
 * Portefeuille (doc 05 § 3 ter) : LECTURE seule. Données financières : jamais de cache navigateur
 * (`no-store`, DF-32) ; le client API refuse d'ailleurs `cache: 'default'` hors catalogue.
 */

export function fetchWallet(signal?: AbortSignal): Promise<Wallet> {
  return apiRequest<Wallet>('/api/wallet', signal ? { signal } : {});
}

export function fetchTransactions(
  options: { cursor?: string | null; signal?: AbortSignal } = {},
): Promise<WalletTransactionsResponse> {
  const query = options.cursor ? `?cursor=${encodeURIComponent(options.cursor)}` : '';
  return apiRequest<WalletTransactionsResponse>(
    `/api/wallet/transactions${query}`,
    options.signal ? { signal: options.signal } : {},
  );
}
