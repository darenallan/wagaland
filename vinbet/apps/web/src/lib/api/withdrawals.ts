import type {
  CreateWithdrawalBody,
  StartWithdrawalOtpBody,
  StartWithdrawalOtpResult,
  Withdrawal,
  WithdrawalList,
  WithdrawalOptions,
} from '@vinbet/shared/schemas';
import { apiRequest } from './client.ts';

/**
 * Retraits (doc 05 § 3 quinquies). Données financières : jamais de cache navigateur (`no-store`).
 * Aucun bénéficiaire n'est jamais envoyé : l'API utilise le numéro vérifié du compte.
 */

export function fetchWithdrawalOptions(signal?: AbortSignal): Promise<WithdrawalOptions> {
  return apiRequest<WithdrawalOptions>('/api/withdrawal/options', signal ? { signal } : {});
}

export function startWithdrawalOtp(
  body: StartWithdrawalOtpBody,
): Promise<StartWithdrawalOtpResult> {
  return apiRequest<StartWithdrawalOtpResult>('/api/withdrawals/otp', { method: 'POST', body });
}

export function createWithdrawal(
  body: CreateWithdrawalBody,
  idempotencyKey: string,
): Promise<Withdrawal> {
  return apiRequest<Withdrawal>('/api/withdrawals', { method: 'POST', body, idempotencyKey });
}

export function fetchWithdrawals(signal?: AbortSignal): Promise<WithdrawalList> {
  return apiRequest<WithdrawalList>('/api/withdrawals', signal ? { signal } : {});
}

export function fetchWithdrawal(id: string, signal?: AbortSignal): Promise<Withdrawal> {
  return apiRequest<Withdrawal>(
    `/api/withdrawals/${encodeURIComponent(id)}`,
    signal ? { signal } : {},
  );
}

export function cancelWithdrawal(id: string): Promise<Withdrawal> {
  return apiRequest<Withdrawal>(`/api/withdrawals/${encodeURIComponent(id)}/cancel`, {
    method: 'POST',
  });
}
