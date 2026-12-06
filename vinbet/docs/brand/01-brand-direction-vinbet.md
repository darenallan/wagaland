# 01 — Direction artistique & univers de marque

## 1. Positionnement visuel
**VinBet = le casino « salle de contrôle », pas la « machine à sous qui clignote ».**
Une interface nocturne, calme et très lisible où une seule couleur vive dit « c'est ici qu'on agit ».
Références d'ambiance : tableau de bord de fintech, éditorial sportif, salon feutré — pas néons ni pluie de pièces.

**Promesse perçue** : *clarté, rythme, maîtrise.* Le joueur sait toujours où il en est (solde, mise, limites)
et quelle est la prochaine action possible.

## 2. Ton de marque
| Axe | On fait | On évite |
|---|---|---|
| Voix | Directe, courte, assurée (« Jouer », « Déposer ») | Hyperboles (« GAGNEZ GROS !!! »), urgence artificielle |
| Énergie | Rythme par le mouvement et la typographie | Clignotements, confettis permanents |
| Responsabilité | Limites, durée de session et aide visibles, sans culpabiliser | Messages légaux cachés ou en gris illisible |

## 3. Règle chromatique 2 + 1
> ⚠ Cette section a été auditée dans le document 04 : la règle dérive (13 teintes dans la maquette, double CTA, 60/30/10 non tenu). Pistes alternatives dans le document 06.


| Rôle | Nom | HEX | Usage | Part visée |
|---|---|---|---|---|
| Structure 1 (sombre) | **Encre Marine** | `#0E1B2C` | Fond de page, en-tête, texte sur surfaces claires | ~60 % |
| Structure 2 (claire/chaude) | **Ivoire Sable** | `#F4EFE6` | Texte principal sur fond sombre, surfaces claires (caisse, légal, mode clair) | ~30 % |
| **Accent unique** | **Signal Citron** | `#C8F53C` | **CTA principaux** et signaux d'action clés | **≤ 10 %** |

Teintes dérivées (non comptées comme couleurs de marque, ce sont des tons des deux couleurs structurantes) :

| Token | HEX | Rôle |
|---|---|---|
| `surface-raised` | `#16283D` | Cartes et panneaux sur Encre Marine |
| `border` | `#2A4260` | Filets décoratifs (jamais seul porteur d'information) |
| `text-muted` | `#9AA7B8` | Texte secondaire sur fonds sombres |
| `danger` (fonctionnel) | `#FF8A7A` | Erreurs de formulaire uniquement |

### Règles d'usage de l'accent
1. **Un seul CTA Citron par écran visible** (le plus important). Les autres actions sont en contour Ivoire ou lien.
2. Citron = *action ou signal d'action* : Jouer, S'inscrire, Déposer, Lancer, badge « Live » en cours, focus actif.
3. Jamais en fond de grande surface, jamais en texte courant, jamais en décor.
4. Texte sur Citron : **Encre Marine** uniquement.
5. Pas de rouge/vert « gagné/perdu » : un gain s'affiche en Ivoire gras, une perte en `text-muted`. On évite ainsi l'effet « feu d'artifice » et la dramatisation des pertes. **⚠ Règle révisée dans le document 04 : atténuer les pertes est une erreur ; gains et pertes doivent avoir le même poids.**

### Garde-fous de contraste (calculés, formule WCAG 2.x)
| Paire | Ratio | Verdict |
|---|---|---|
| Ivoire / Encre | 15,1 : 1 | AAA |
| Citron / Encre | 13,7 : 1 | AAA (texte et bouton) |
| Encre sur Citron (libellé CTA) | 13,7 : 1 | AAA |
| Brume `#9AA7B8` / Encre | 7,1 : 1 | AAA |
| Brume / surface-raised | 6,1 : 1 | AA |
| Citron / surface-raised | 11,8 : 1 | AAA |
| **Citron / Ivoire** | **1,1 : 1** | **Interdit** (texte ou icône Citron sur fond clair) |
| Bordure / Encre | 1,7 : 1 | Décoratif seulement (un composant interactif a besoin de ≥ 3 : 1 → utiliser Ivoire ou Citron) |

Mode clair : le CTA reste Citron **avec libellé Encre et contour Encre 2 px** (le Citron seul ne ressort pas sur Ivoire).
Ne jamais s'appuyer sur la couleur seule : toujours libellé + icône ou forme.

## 4. Typographie
- **Titres / chiffres clés : Space Grotesk** (500–700). Caractère géométrique, bon rythme en capitales.
- **Texte / interface : Inter** (400–600), avec `font-variant-numeric: tabular-nums` pour soldes, mises, cotes.
- Échelle (base 16 px, ratio ~1,25) : 12 · 14 · 16 · 20 · 25 · 31 · 39 · 49.
- Corps ≥ 16 px sur mobile, interlignage 1,5 ; titres 1,1–1,2 ; pas de majuscules continues au-delà de 3 mots.
- Les mentions légales et d'aide au jeu gardent la **même taille de corps** que le reste (≥ 14 px), pas de micro-texte.

## 5. Ambiance des pages clés
| Page | Ambiance | Point focal (accent) |
|---|---|---|
| Accueil | Hero sombre sobre, un message, une action, rangée de jeux | « Jouer maintenant » |
| Lobby jeux | Grille de cartes homogènes, filtres en ligne, recherche | « Jouer » sur la carte survolée |
| Promotions / bonus | Cartes claires (Ivoire) lisibles, conditions visibles *avant* le clic | « Activer l'offre » |
| Caisse / compte | Surface claire, formulaire aéré, solde et limites en tête | « Déposer » (puis « Confirmer ») |

## 6. Hypothèses et limites
- **Cadre légal** : les jeux de casino en ligne ne sont pas autorisés partout (par exemple, en France, les machines à sous et la roulette en ligne ne le sont pas). Marché cible, licence et mentions obligatoires sont à confirmer **avant** toute mise en production ; ce dossier ne les couvre pas.
- Les ratios sont calculés, pas testés sur écrans réels : à valider sur appareils (luminosité faible, daltonisme).
- Le Citron peut paraître « tech » plutôt que « casino » : choix assumé pour se démarquer du rouge/or. À tester auprès de la cible.
- Pas de photos ni d'illustrations de jeux définies à ce stade ; leur traitement (désaturé, teinté Encre) reste à spécifier.
- Aucune donnée chiffrée de marché n'a été utilisée.
