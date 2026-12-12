import type {
  Bet,
  BetList,
  OpenBet,
  OpenBetResponse,
  RotateSeedResult,
  Rules,
  SeedInfo,
} from '@vinbet/shared/schemas';
import { apiRequest, newIdempotencyKey } from './client.ts';

/**
 * Jeux instantanés (doc 05 § 3 septies). Données personnelles (paris, graines) : toujours `no-store`, jamais de
 * cache navigateur. Aucune route n'accepte de résultat, de paiement ni d'identifiant de joueur.
 */

const base = (slug: string): string => `/api/games/${encodeURIComponent(slug)}`;

export function fetchRules(slug: string, signal?: AbortSignal): Promise<Rules> {
  return apiRequest<Rules>(`${base(slug)}/rules`, {
    skipAuthRedirect: true,
    ...(signal ? { signal } : {}),
  });
}

export function fetchSeed(signal?: AbortSignal): Promise<SeedInfo> {
  return apiRequest<SeedInfo>('/api/seeds/current', signal ? { signal } : {});
}

export function saveClientSeed(clientSeed: string): Promise<SeedInfo> {
  return apiRequest<SeedInfo>('/api/seeds/client-seed', {
    method: 'PUT',
    body: { clientSeed },
  });
}

export function rotateSeeds(
  idempotencyKey: string = newIdempotencyKey(),
): Promise<RotateSeedResult> {
  return apiRequest<RotateSeedResult>('/api/seeds/rotate', {
    method: 'POST',
    body: {},
    idempotencyKey,
  });
}

export interface PlaceBody {
  readonly stake: number;
  readonly side?: 'pile' | 'face';
  readonly mines?: number;
}

/** `201` neuf ou `200` rejeu : même réponse. La clé est fournie par l'appelant (conservée tant que le résultat est incertain). */
export function placeBet(
  slug: string,
  body: PlaceBody,
  idempotencyKey: string,
): Promise<Bet | OpenBet> {
  return apiRequest<Bet | OpenBet>(`${base(slug)}/bets`, {
    method: 'POST',
    body,
    idempotencyKey,
  });
}

export function fetchOpenBet(slug: string, signal?: AbortSignal): Promise<OpenBetResponse> {
  return apiRequest<OpenBetResponse>(`${base(slug)}/bets/open`, signal ? { signal } : {});
}

export function revealCell(slug: string, betId: string, cell: number): Promise<Bet | OpenBet> {
  return apiRequest<Bet | OpenBet>(`${base(slug)}/bets/${encodeURIComponent(betId)}/reveal`, {
    method: 'POST',
    body: { cell },
  });
}

export function cashOutBet(slug: string, betId: string): Promise<Bet> {
  return apiRequest<Bet>(`${base(slug)}/bets/${encodeURIComponent(betId)}/cashout`, {
    method: 'POST',
    body: {},
  });
}

export function fetchBets(
  slug: string,
  options: { limit?: number; cursor?: string | null; signal?: AbortSignal } = {},
): Promise<BetList> {
  const params = new URLSearchParams({ limit: String(options.limit ?? 20) });
  if (options.cursor) params.set('cursor', options.cursor);
  return apiRequest<BetList>(`${base(slug)}/bets?${params.toString()}`, {
    skipAuthRedirect: true,
    ...(options.signal ? { signal: options.signal } : {}),
  });
}

/** Une réponse sans `payout` ni `result` est une partie ouverte. */
export function isFinal(bet: Bet | OpenBet): bet is Bet {
  return bet.status !== 'PLACED';
}
