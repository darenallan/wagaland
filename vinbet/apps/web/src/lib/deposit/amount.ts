/**
 * Saisie du montant d'un dépôt (doc 11 § 2 quater). Les bornes viennent TOUJOURS de l'API
 * (`min`/`max` du réseau) : aucune valeur de plage n'est écrite ici.
 */

/** Raccourcis proposés (FCFA), filtrés par la plage du réseau choisi. */
export const AMOUNT_SHORTCUTS: readonly number[] = [2_000, 5_000, 10_000, 25_000, 50_000];

const SPACES = /\s/g; // \s couvre les espaces insécables (NBSP, espace fine) du formatage français

/**
 * « 5 000 » → 5000. Chiffres seulement (espaces tolérés à la saisie) ; tout le reste (lettres, virgule,
 * point, signe) → `null`. Un champ vide → `null` aussi (rien à valider).
 */
export function parseAmountInput(text: string): number | null {
  const compact = text.replace(SPACES, '');
  if (!/^\d{1,9}$/.test(compact)) return null;
  return Number(compact);
}

export type AmountProblem = 'empty' | 'invalid' | 'out_of_range';

export function amountProblem(text: string, min: number, max: number): AmountProblem | null {
  if (text.replace(SPACES, '') === '') return 'empty';
  const amount = parseAmountInput(text);
  if (amount === null) return 'invalid';
  return amount < min || amount > max ? 'out_of_range' : null;
}

export function shortcutsFor(min: number, max: number): number[] {
  return AMOUNT_SHORTCUTS.filter((value) => value >= min && value <= max);
}
