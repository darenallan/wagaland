import type { Game, GameListResponse } from '@vinbet/shared/schemas';
import { apiRequest } from './client.ts';

/**
 * Catalogue public (doc 05 § 3 bis) : seul appel autorisé à utiliser le cache HTTP du navigateur
 * (`Cache-Control: public, max-age=30` + ETag). Aucun nom de jeu n'est codé en dur : tout vient de la base.
 */

export async function fetchGames(signal?: AbortSignal): Promise<Game[]> {
  const res = await apiRequest<GameListResponse>('/api/games', {
    cache: 'default',
    skipAuthRedirect: true,
    ...(signal ? { signal } : {}),
  });
  return res.items;
}

export function fetchGame(slug: string, signal?: AbortSignal): Promise<Game> {
  return apiRequest<Game>(`/api/games/${encodeURIComponent(slug)}`, {
    cache: 'default',
    skipAuthRedirect: true,
    ...(signal ? { signal } : {}),
  });
}
