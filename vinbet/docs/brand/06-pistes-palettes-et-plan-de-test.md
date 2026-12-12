# 06 — Trois pistes de palettes (2 + 1) et plan de test

Toutes les valeurs sont calculées (WCAG 2.x). Les notes sont des **jugements de DA, non mesurés**. Comparaison visuelle dans l'artefact.
Rappel de la règle reformulée : **2 couleurs de marque + 1 accent + rampe neutre + couleurs fonctionnelles**, accent réservé aux actions.

## Palette actuelle (référence)
Encre Marine `#0E1B2C` · Ivoire Sable `#F4EFE6` · Signal Citron `#C8F53C`. Voir document 04 pour l'audit.

## A — « Papier & Bleu » : moderne, fort contraste, lisible (clair d'abord)
| Rôle | Nom | HEX |
|---|---|---|
| Structure 1 | Papier | `#F6F4EF` |
| Structure 2 | Graphite | `#16191F` |
| Accent | Bleu Signal | `#2457F5` |
| Surface / secondaire | Blanc `#FFFFFF` · gris `#4F5666` · filet `#DAD5C8` | |

Contrastes : texte/fond 16,0 : 1 · secondaire/fond 6,7 : 1 · libellé blanc sur CTA 5,6 : 1 · accent/fond 5,1 : 1.
- **Pourquoi ça marche** : lisibilité maximale (textes légaux, caisse, conditions d'offre), image « transparente », accent bleu lisible aussi comme lien/focus (≥ 3 : 1 sur le fond), et **différenciation** si le marché est majoritairement sombre [Hypothèse].
- **Pourquoi ça peut échouer** : moins d'« ambiance casino » et d'énergie ; fond lumineux inconfortable de nuit en environnement sombre [Limite : études partagées] ; le bleu est très répandu (banal, « fintech »).
- **À choisir si** : priorité à la confiance, à la clarté, au jeu responsable, usage diurne.

## B — « Vert bouteille & Cuivre » : chaleureux, éditorial, maîtrisé (sombre chaud)
| Rôle | Nom | HEX |
|---|---|---|
| Structure 1 | Vert Bouteille | `#10281F` |
| Structure 2 | Crème Beurre | `#F2E8D5` |
| Accent | Cuivre Ambre | `#E9963A` |
| Surface / secondaire | `#173A2D` · `#A9BCB0` · filet `#2C5443` | |

Contrastes : texte/fond 12,8 : 1 · secondaire/fond 7,8 : 1 · libellé sombre sur CTA 6,6 : 1 · accent/fond 6,6 : 1.
- **Pourquoi ça marche** : chaleur, « salon privé », exclusivité sans néon ; luminance d'accent modérée (≈ 0,39 contre ≈ 0,78 pour le Citron) donc moins d'éblouissement [Fait : calcul] ; sombre mais pas noir-bleu froid.
- **Pourquoi ça peut échouer** : vert + or/cuivre = **cliché du tapis de jeu** [Hypothèse] ; risque « daté » ou « ostentatoire » ; cuivre sur vert demande de la finesse typographique.
- **À choisir si** : positionnement premium/éditorial, ambiance, sessions du soir, marque que l'on veut mémorable par le ton plutôt que par l'énergie.

## C — « Indigo Nuit & Corail » : dynamique, digital, sobre
| Rôle | Nom | HEX |
|---|---|---|
| Structure 1 | Indigo Nuit | `#17163A` |
| Structure 2 | Lavande Brume | `#ECEAF8` |
| Accent | Corail Vif | `#FF6F59` |
| Surface / secondaire | `#211F4D` · `#A9A6CC` · filet `#3A3772` | |

Contrastes : texte/fond 14,6 : 1 · secondaire/fond 7,4 : 1 · libellé sombre sur CTA 6,3 : 1 · accent/fond 6,3 : 1.
- **Pourquoi ça marche** : énergie et modernité conservées, mais **chaleur de l'accent** (complémentaire de l'indigo) avec luminance moyenne (≈ 0,33) ; l'indigo est moins « noir-bleu froid » que l'Encre Marine ; se détache du Citron/néon.
- **Pourquoi ça peut échouer** : corail proche du rouge d'alerte (confusion avec l'erreur : prévoir une autre teinte pour les erreurs) ; indigo + corail = codes « streaming/gaming » [Hypothèse] ; accent à saturation maximale à surveiller.
- **À choisir si** : on veut rester dynamique et nocturne, avec moins d'agressivité que le néon.

## Comparaison (jugement de DA, 1 à 3, non pondéré)
| Critère | Actuelle | A | B | C |
|---|---|---|---|---|
| Impact immédiat (énergie, modernité) | 3 | 2 | 2 | 3 |
| Le CTA se détache sans éblouir | 2 | 3 | 3 | 3 |
| Confort sur la durée | 2 | 2 | 3 | 3 |
| Distinctivité | 1 | 3 | 2 | 2 |
| Crédibilité / confiance | 2 | 3 | 2 | 2 |
| Textes longs (légal, caisse) | 2 | 3 | 2 | 2 |
| Risque de cliché (3 = faible) | 1 | 2 | 1 | 2 |
Ces notes ne sont **pas** additionnées : leur pondération dépend de l'objectif (attractivité immédiate vs confort et clarté).

## Recommandation provisoire (à valider par test)
- **Si l'objectif est l'attractivité immédiate + la nuit : C.** Si c'est la confiance et la lisibilité : **A**. B est le pari « marque premium ».
- Ma préférence actuelle, sans test : **C pour l'interface de jeu (sombre), avec un thème clair dérivé pour la caisse, le légal et les promotions.** [Hypothèse] Limite : un accent chaud sur fond clair nécessite un contour ou une version plus profonde (le même problème que le Citron sur Ivoire).
- La palette actuelle n'est pas « fausse » ; elle est surtout **la moins distinctive** et la plus lumineuse. À conserver comme **référence de comparaison**.

## Plan de test proposé
1. **Contrôle technique** : contraste mesuré en vrai (OLED, luminosité basse), simulation de daltonisme, lecture en plein soleil.
2. **Test de préférence et de perception** (5 à 8 personnes de la cible par palette) : « Quelle impression ? Où cliquez-vous ? Que comprenez-vous de l'offre ? ». Pas de promesse de gain.
3. **Test de tâche** : trouver un jeu, déposer, ouvrir ses limites. Mesurer temps, erreurs, hésitations.
4. **Garde-fous éthiques** : mesurer aussi l'usage des outils de limites et la perception de transparence ; **ne pas optimiser le temps passé** comme indicateur de succès.
5. Décision : retenir la palette qui gagne sur **clarté et confiance**, pas sur la seule durée de session.
