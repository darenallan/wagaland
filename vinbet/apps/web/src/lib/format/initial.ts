/** Initiale (majuscule) d'un nom, pour la vignette provisoire. Gère les caractères hors BMP. */
export function initialOf(name: string): string {
  const first = Array.from(name.trim())[0];
  return first === undefined ? '' : first.toLocaleUpperCase('fr');
}
