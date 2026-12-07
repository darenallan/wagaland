/**
 * Cadence du suivi d'un retrait (doc 11 § 2 quinquies) : `GET` toutes les 5 s pendant 2 minutes, puis
 * toutes les 30 s. Aucune route `refresh` : le joueur n'appelle jamais le relais, le serveur règle par
 * webhook et cron.
 */
export const FAST_POLL_MS = 5_000;
export const SLOW_POLL_MS = 30_000;
export const FAST_PHASE_MS = 2 * 60_000;

export function pollDelay(elapsedMs: number): number {
  return elapsedMs < FAST_PHASE_MS ? FAST_POLL_MS : SLOW_POLL_MS;
}

/** Phases qui peuvent encore changer sans action du joueur. */
export function isActivePhase(phase: string): boolean {
  return phase === 'awaiting_approval' || phase === 'sending';
}
