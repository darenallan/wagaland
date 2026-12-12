import type { Round, RoundList } from '@vinbet/shared/schemas';
import { apiRequest } from './client.ts';

/**
 * Manches terminées (doc 05 § 3 sexies) : publiques, sans cookie, `no-store`. Aucune donnée de joueur.
 */

export async function fetchRounds(slug: string, signal?: AbortSignal): Promise<Round[]> {
  const res = await apiRequest<RoundList>(
    `/api/games/${encodeURIComponent(slug)}/rounds?limit=20`,
    {
      skipAuthRedirect: true,
      ...(signal ? { signal } : {}),
    },
  );
  return res.items;
}

export function fetchRound(slug: string, id: string, signal?: AbortSignal): Promise<Round> {
  return apiRequest<Round>(
    `/api/games/${encodeURIComponent(slug)}/rounds/${encodeURIComponent(id)}`,
    { skipAuthRedirect: true, ...(signal ? { signal } : {}) },
  );
}
