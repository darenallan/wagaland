/**
 * Cadences du suivi d'un dépôt (doc 11 § 2 quater) : `GET` toutes les 3 s pendant les 2 premières minutes,
 * puis 10 s ; 30 s après 10 minutes d'attente. `POST …/refresh` (qui interroge SasPay) toutes les 15 s.
 */
export const FAST_POLL_MS = 3_000;
export const SLOW_POLL_MS = 10_000;
export const IDLE_POLL_MS = 30_000;
export const REFRESH_EVERY_MS = 15_000;
export const FAST_PHASE_MS = 2 * 60_000;
export const LONG_WAIT_MS = 10 * 60_000;

export function pollDelay(elapsedMs: number): number {
  if (elapsedMs < FAST_PHASE_MS) return FAST_POLL_MS;
  if (elapsedMs < LONG_WAIT_MS) return SLOW_POLL_MS;
  return IDLE_POLL_MS;
}

export function isLongWait(elapsedMs: number): boolean {
  return elapsedMs >= LONG_WAIT_MS;
}

/** Un `refresh` est dû quand 15 s se sont écoulées depuis le dernier (ou depuis l'ouverture de la page). */
export function refreshDue(nowMs: number, lastRefreshMs: number): boolean {
  return nowMs - lastRefreshMs >= REFRESH_EVERY_MS;
}
