/**
 * Délais PROGRESSIFS entre deux demandes d'OTP (doc 06 § 2, décision du 6/12/2026).
 * Fonctions pures : testables sans base.
 */

/** Attente (secondes) après le n-ième envoi pour un même numéro sur 24 h glissantes. */
export const PHONE_DELAYS_SECONDS = [60, 120, 300, 900, 3600] as const;

/** Attente (secondes) entre deux envois d'une même IP, une fois les envois libres épuisés. */
export const IP_DELAYS_SECONDS = [60, 120, 300, 900, 3600] as const;

/** Envois libres par IP et par heure (réseaux mobiles à IP partagée). */
export const IP_FREE_SENDS_PER_HOUR = 10;

/** 3 défis verrouillés pour un numéro en 1 h → numéro bloqué 1 h. */
export const LOCKED_CHALLENGES_BEFORE_BLOCK = 3;

/** `n` ≥ 1 : rang de l'envoi pour ce numéro (le défi en cours de création compte). */
export function phoneDelaySeconds(n: number): number {
  const index = Math.min(Math.max(Math.trunc(n), 1), PHONE_DELAYS_SECONDS.length) - 1;
  return PHONE_DELAYS_SECONDS[index] ?? 3600;
}

/** `m` = envois de l'IP sur les 60 dernières minutes, AVANT la demande. 0 si aucun délai n'est dû. */
export function ipDelaySeconds(m: number): number {
  if (m < IP_FREE_SENDS_PER_HOUR) return 0;
  const index = Math.min(m - IP_FREE_SENDS_PER_HOUR, IP_DELAYS_SECONDS.length - 1);
  return IP_DELAYS_SECONDS[index] ?? 3600;
}
