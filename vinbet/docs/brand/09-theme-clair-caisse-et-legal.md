# 09 — Surface claire dérivée : caisse, compte et pages légales

La surface claire se **superpose** à la variante tirée au sort (« encre » ou « indigo ») : un joueur reste dans la même identité entre le jeu (sombre) et la caisse (claire), donc le test A/B reste cohérent.
Code : `vinbet/themes/surface-light.css` (après `themes.css`) ; usage : `<body data-surface="light">` ou un conteneur. Démonstrations : `demo-caisse.html`, `demo-legal.html`.

## Pourquoi une surface claire ici
[Hypothèse] Caisse et légal sont des tâches de **lecture et de vérification** : montants, conditions, limites. On y privilégie la lisibilité et le calme plutôt que l'ambiance. Les études sur clair/sombre sont partagées (voir 05) ; le choix est donc une décision de produit, pas une preuve.

## Tokens (valeurs calculées, WCAG 2.x)
| Token | Encre clair | Indigo clair | Rôle |
|---|---|---|---|
| `--vb-bg` | `#F4EFE6` Ivoire Sable | `#F3F2FA` | Fond de page |
| `--vb-text` | `#0E1B2C` Encre Marine | `#17163A` Indigo Nuit | Texte, bordures actives, point du logo |
| `--vb-muted` | `#4A5668` | `#4A4877` | Texte secondaire |
| `--vb-surface` | `#FFFFFF` | `#FFFFFF` | Cartes, champs |
| `--vb-border` | `#CFC8B8` | `#C9C6E3` | Filets décoratifs uniquement |
| `--vb-field` | `#6B7280` | `#6B6A94` | Bord des champs et choix (≥ 3 : 1) |
| `--vb-danger` | `#B3261E` | `#A3173F` | Erreurs (toujours avec icône et texte) |
| Accent | `#C8F53C` Citron | `#FF6F59` Corail | **CTA uniquement**, inchangé |

| Contraste mesuré | Encre clair | Indigo clair |
|---|---|---|
| Texte / fond | 15,1 : 1 | 15,6 : 1 |
| Secondaire / fond | 6,5 : 1 | 7,6 : 1 |
| Libellé de CTA sur l'accent | 13,7 : 1 | 6,3 : 1 |
| Bordure du CTA / fond (composant) | 15,1 : 1 | 15,6 : 1 |
| Erreur / fond | 5,7 : 1 | 6,9 : 1 |
| Bord de champ / fond | 4,2 : 1 | 4,6 : 1 |
| **Accent seul / fond** | **1,1 : 1** | **2,5 : 1** |

## La règle clé : l'accent ne s'utilise jamais seul sur clair
[Fait] Le Citron (1,1 : 1) et le Corail (2,5 : 1) sont **insuffisants** seuls sur fond clair. Donc :
1. Le **CTA reste en aplat d'accent** (même apparence que sur sombre) avec un **contour de 2 px couleur du texte** : le composant est identifiable (15 : 1) et le libellé lisible.
2. **Aucun** texte, icône, soulignement ou liseré d'accent sur clair.
3. Le **point du logo** passe en couleur de texte (monochrome) via `--vb-logo-dot`. Le logo lui-même est inchangé.
4. **Un seul CTA plein par écran** (ici : « Déposer »). Les autres actions sont des liens soulignés ou des boutons contour.

## Caisse : principes de conception
- Montant, limite restante et solde **visibles avant** l'action ; récapitulatif (montant, frais, nouveau solde) avant confirmation.
- **Aucune** présélection d'un moyen de paiement, **aucun** montant « recommandé » ou mis en avant, **aucun** compte à rebours ni urgence artificielle, aucune case précochée.
- Montants rapides **à poids égal** (10 / 20 / 50 € sont des exemples d'interface, pas des recommandations).
- Dépassement de limite : message explicite (icône + texte + `aria-invalid`), bouton désactivé **avec explication visible**.
- Outils de jeu responsable (limites, pause, auto-exclusion, numéro d'aide) **à côté** du formulaire, en 1 clic.
- Mobile d'abord : cibles ≥ 44 px, un seul flux, pas de défilement horizontal (vérifié à 390 px).

### Sécurité (à respecter à l'intégration)
- **Ne jamais** saisir ni transiter les données de carte dans vos propres champs : champs hébergés par le prestataire de paiement (iframe/champs sécurisés), ce qui limite aussi votre périmètre PCI DSS.
- HTTPS partout, cookies `Secure` + `SameSite`, jeton anti-CSRF sur le formulaire, **idempotence** côté serveur (un double-clic ne doit pas déposer deux fois), contrôle de la limite **côté serveur** (jamais seulement côté navigateur).
- En-têtes `Content-Security-Policy`, `X-Content-Type-Options`, `Referrer-Policy`. La démonstration n'envoie rien.

## Légal : principes de lecture
- Colonne de **68 caractères maximum**, corps 18 px, interligne 1,65, titres hiérarchisés, sommaire cliquable, version et date de mise à jour.
- Bloc **« En bref »** en langage simple au-dessus du texte juridique : ce que vous recevez, ce qu'il faut faire avant de retirer (**en euros**, pas seulement en multiple), durée, jeux concernés, possibilité de refuser. [Fait] La compréhension des conditions de mise est faible (7 personnes sur 10 ne savent pas les calculer, voir 05).
- Les textes juridiques eux-mêmes sont **à fournir par votre conseil** : la page ne contient que la mise en page et des `[placeholders]`.

## Vérifié (réalisé dans cette session)
- Rendu dans Chromium des deux surfaces × deux variantes (caisse et légal) et en mobile.
- **axe-core** (WCAG 2.0 / 2.1 / 2.2 niveaux A et AA) : **0 violation** sur 5 états (caisse et légal, « encre » et « indigo », plus l'état d'erreur de la caisse).
- Comportement : montant > limite d'exemple → message d'erreur, bouton désactivé, `aria-invalid="true"`.

## Limites
- L'automate ne détecte qu'une partie des problèmes d'accessibilité : un test **au clavier et avec un lecteur d'écran** reste à faire.
- Le CTA avec contour est plus « lourd » que sur sombre : jugement visuel de ma part, à confirmer avec des utilisateurs.
- Valeurs `#B3261E`, `#A3173F` (erreur) et `#6B7280` (champs) choisies pour passer les seuils, non testées en daltonisme réel.
- Non couvert : feuille de style d'impression, mode sombre de la caisse, thème « clair » pour tout le site, intégration réelle du prestataire de paiement, contenus juridiques.
- La caisse en surface claire est la **même pour les deux variantes** : les métriques de caisse du test A/B mesurent donc surtout l'effet de la variante sur le parcours en amont, pas un thème de caisse différent.
