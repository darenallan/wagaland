import { fr } from '#lib/i18n/fr.ts';

/** Durée courte pour les délais d'attente : `45 s`, `2 min`, `1 h` (arrondie au-dessus). */
export function formatWait(seconds: number): string {
  const s = Math.max(1, Math.ceil(seconds));
  if (s < 60) return fr.units.seconds(s);
  if (s < 3600) return fr.units.minutes(Math.ceil(s / 60));
  return fr.units.hours(Math.ceil(s / 3600));
}
