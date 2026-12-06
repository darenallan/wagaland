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
    greeting: (firstName: string) => `Bonjour ${firstName}`,
    logout: 'Se déconnecter',
    loggingOut: 'Déconnexion…',
  },
  common: {
    loading: 'Chargement…',
    retry: 'Réessayer',
  },
  catalogue: {
    heading: 'Jeux',
    loading: 'Chargement des jeux…',
    empty: 'Aucun jeu pour le moment.',
    play: 'Jouer',
    status: {
      coming_soon: 'Bientôt',
      maintenance: 'En maintenance',
    },
  },
  jeu: {
    back: '← Tous les jeux',
    loading: 'Chargement du jeu…',
    comingSoon: 'Bientôt disponible',
    comingSoonText: 'Ce jeu arrive bientôt. Revenez nous voir !',
    maintenance: 'En maintenance',
    maintenanceText: 'Ce jeu est momentanément indisponible. Revenez bientôt.',
    notFound: 'Jeu introuvable',
    notFoundText: "Ce jeu n'existe pas ou n'est plus proposé.",
    engineError: 'Impossible de charger ce jeu.',
  },
  errorPage: {
    notFoundTitle: 'Page introuvable',
    notFoundText: "Cette page n'existe pas.",
    genericTitle: 'Une erreur est survenue',
    genericText: 'Réessayez plus tard.',
    home: "Retour à l'accueil",
  },
  connexion: {
    title: 'Connexion',
    heading: 'Connectez-vous ou créez votre compte',
    intro: 'Entrez votre numéro de téléphone mobile : nous vous envoyons un code par SMS.',
    countryLabel: 'Pays',
    phoneLabel: 'Numéro de téléphone mobile',
    send: 'Recevoir le code',
    sending: 'Envoi en cours…',
    securityCheck: 'Vérification de sécurité',
    securityPending: 'Vérification de sécurité en cours…',
    codeHeading: 'Saisissez le code reçu',
    codeSentTo: (masked: string) => `Code envoyé au ${masked}`,
    codeLabel: 'Code à 6 chiffres',
    verify: 'Valider',
    verifying: 'Vérification…',
    changeNumber: 'Changer de numéro',
    resend: 'Renvoyer le code',
    resendIn: (wait: string) => `Nouveau code possible dans ${wait}`,
    retryIn: (wait: string) => `Réessayez dans ${wait}.`,
    attemptsLeft: (n: number) => (n > 1 ? `Il vous reste ${n} essais.` : 'Il vous reste 1 essai.'),
    bjAdd01: 'Ajoutez 01 devant votre ancien numéro à 8 chiffres.',
  },
  bienvenue: {
    title: 'Bienvenue',
    heading: 'Bienvenue sur VinBet',
    intro: 'Dites-nous comment vous appeler pour terminer votre inscription.',
    firstNameLabel: 'Prénom',
    lastNameLabel: 'Nom',
    nameHelp: 'Lettres, espaces, tirets et apostrophes uniquement.',
    invalidName: 'Saisissez un prénom et un nom valides (60 caractères maximum, sans chiffres).',
    submit: 'Continuer',
    submitting: 'Enregistrement…',
  },
  units: {
    seconds: (n: number) => `${n} s`,
    minutes: (n: number) => `${n} min`,
    hours: (n: number) => `${n} h`,
  },
  errors: {
    network: 'Connexion impossible. Vérifiez votre réseau et réessayez.',
    unknown: 'Une erreur est survenue. Réessayez plus tard.',
  },
} as const;

export type Messages = typeof fr;
