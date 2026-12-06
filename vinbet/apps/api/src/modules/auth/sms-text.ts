/** Texte du SMS (doc 06 § 6). Ce n'est pas un texte d'interface : il reste côté API. */
export function otpSmsText(code: string): string {
  return `Code VinBet : ${code}. Valable 5 min. Ne le partagez avec personne.`;
}
