/**
 * Montants : entiers XOF uniquement (DF-06). Aucun flottant pour l'argent.
 *
 * La conversion en chaîne décimale (`"5000.00"`) n'existe QUE dans l'adaptateur
 * SasPay (providers/saspay, lot L4) : elle n'a pas sa place ici.
 */

/** Montant en XOF : entier, jamais flottant. */
export type Xof = number;

export function isXof(value: unknown): value is Xof {
  return typeof value === 'number' && Number.isSafeInteger(value);
}

/** Valide qu'une valeur est un montant XOF entier et sûr ; lève sinon. */
export function assertXof(value: unknown, label = 'montant'): asserts value is Xof {
  if (!isXof(value)) {
    throw new RangeError(`${label} doit être un entier XOF sûr (reçu : ${String(value)})`);
  }
}

/**
 * Convertit la valeur d'une colonne `bigint` (renvoyée en chaîne par postgres.js)
 * en `number`, et LÈVE une erreur au-delà de `Number.MAX_SAFE_INTEGER` (doc 02 § 4).
 */
export function parseBigint(raw: string | bigint): Xof {
  const big = typeof raw === 'bigint' ? raw : BigInt(raw);
  if (big > BigInt(Number.MAX_SAFE_INTEGER) || big < BigInt(Number.MIN_SAFE_INTEGER)) {
    throw new RangeError(`Entier hors des bornes sûres : ${big.toString()}`);
  }
  return Number(big);
}

/** Addition sûre : lève si le résultat sort des entiers sûrs. */
export function addXof(a: Xof, b: Xof): Xof {
  assertXof(a);
  assertXof(b);
  const sum = a + b;
  assertXof(sum, 'somme');
  return sum;
}

/**
 * Formate un montant pour l'affichage : `12 500 FCFA` (espace insécable fine
 * comme séparateur de milliers, locale `fr-FR`). Affichage seulement.
 */
export function formatXof(amount: Xof): string {
  assertXof(amount);
  const grouped = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 0 }).format(amount);
  return `${grouped} FCFA`;
}

/**
 * Montant signé pour l'historique : `+5 000 FCFA` / `−1 000 FCFA` (vrai signe moins U+2212).
 * Zéro s'affiche sans signe. Affichage seulement.
 */
export function formatSignedXof(amount: Xof): string {
  assertXof(amount);
  if (amount === 0) return formatXof(0);
  return `${amount > 0 ? '+' : '\u2212'}${formatXof(Math.abs(amount))}`;
}
