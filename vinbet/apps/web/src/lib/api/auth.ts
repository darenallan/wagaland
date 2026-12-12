import type { CountryCode } from '@vinbet/shared/countries';
import type {
  Me,
  OtpStartResponse,
  OtpVerifyResponse,
  PreselectResponse,
} from '@vinbet/shared/schemas';
import { apiRequest } from './client.ts';

/** Appels de l'API d'authentification (doc 05). Aucun `fetch` ailleurs que dans `client.ts`. */

export function fetchPreselect(): Promise<PreselectResponse> {
  return apiRequest<PreselectResponse>('/api/auth/preselect', { skipAuthRedirect: true });
}

export function startOtp(body: {
  country: CountryCode;
  phone: string;
  turnstileToken: string;
}): Promise<OtpStartResponse> {
  return apiRequest<OtpStartResponse>('/api/auth/otp/start', {
    method: 'POST',
    body,
    skipAuthRedirect: true,
  });
}

export function verifyOtp(body: { challengeId: string; code: string }): Promise<OtpVerifyResponse> {
  return apiRequest<OtpVerifyResponse>('/api/auth/otp/verify', {
    method: 'POST',
    body,
    skipAuthRedirect: true,
  });
}

/** `GET /api/me` au démarrage : un 401 signifie simplement « pas de session ». */
export function fetchMe(): Promise<Me> {
  return apiRequest<Me>('/api/me', { skipAuthRedirect: true });
}

export function completeProfile(body: { firstName: string; lastName: string }): Promise<Me> {
  return apiRequest<Me>('/api/me', { method: 'PATCH', body });
}

export function logout(): Promise<undefined> {
  return apiRequest<undefined>('/api/auth/logout', { method: 'POST', skipAuthRedirect: true });
}
