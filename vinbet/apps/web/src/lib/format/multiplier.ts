/** Multiplicateurs : le serveur parle en centièmes entiers (`m100`, 250 = ×2,50) ; l'affichage est français. */

export function formatM100(m100: number): string {
  const whole = Math.floor(m100 / 100);
  const cents = String(m100 % 100).padStart(2, '0');
  return `${whole},${cents}`;
}

/**
 * « 2 » → 200, « 2,5 » → 250, « 2.75 » → 275. Chiffres et un séparateur décimal (virgule ou point), 2 décimales
 * au plus ; tout le reste → `null`. Champ vide → `null` (rien à valider).
 */
export function parseMultiplierInput(text: string): number | null {
  const compact = text.replace(/\s/g, '').replace(/^[x×]/i, '');
  const match = /^(\d{1,4})(?:[.,](\d{1,2}))?$/.exec(compact);
  if (!match) return null;
  const whole = Number(match[1]);
  const cents = Number((match[2] ?? '').padEnd(2, '0') || '0');
  return whole * 100 + cents;
}
