/**
 * TOUS les textes de l'interface (doc 02 § 7). Aucun texte en dur dans les composants.
 * Les clés sont regroupées par écran ou par zone.
 */
export const fr = {
  brand: {
    name: 'VinBet',
    logoLabel: 'VinBet',
  },
  home: {
    heading: 'Bienvenue sur VinBet',
    soon: 'La plateforme arrive bientôt.',
  },
  errors: {
    network: 'Connexion impossible. Vérifiez votre réseau et réessayez.',
    unknown: 'Une erreur est survenue. Réessayez plus tard.',
  },
} as const;

export type Messages = typeof fr;
