import type { CreateDepositBody, Deposit, DepositOptions } from '@vinbet/shared/schemas';
import { apiRequest } from './client.ts';

/**
 * Dépôts (doc 05 § 3 quater). Données financières : jamais de cache navigateur (`no-store`).
 * La création exige une `Idempotency-Key` : UUID généré par l'appelant et conservé EN MÉMOIRE seulement.
 */

export function fetchDepositOptions(signal?: AbortSignal): Promise<DepositOptions> {
  return apiRequest<DepositOptions>('/api/deposit/options', signal ? { signal } : {});
}

export function createDeposit(body: CreateDepositBody, idempotencyKey: string): Promise<Deposit> {
  return apiRequest<Deposit>('/api/deposits', { method: 'POST', body, idempotencyKey });
}

export function fetchDeposit(id: string, signal?: AbortSignal): Promise<Deposit> {
  return apiRequest<Deposit>(`/api/deposits/${encodeURIComponent(id)}`, signal ? { signal } : {});
}

export function refreshDeposit(id: string, signal?: AbortSignal): Promise<Deposit> {
  return apiRequest<Deposit>(`/api/deposits/${encodeURIComponent(id)}/refresh`, {
    method: 'POST',
    ...(signal ? { signal } : {}),
  });
}

export function confirmDepositOtp(id: string, otp: string): Promise<Deposit> {
  return apiRequest<Deposit>(`/api/deposits/${encodeURIComponent(id)}/confirm-otp`, {
    method: 'POST',
    body: { otp },
  });
}
