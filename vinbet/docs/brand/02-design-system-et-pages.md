# 02 — Design system & structure des pages

## 1. Tokens
```css
:root{
  --vv-ink:#0E1B2C;      /* structure 1 */
  --vv-ivory:#F4EFE6;    /* structure 2 */
  --vv-signal:#C8F53C;   /* accent unique : CTA */
  --vv-raised:#16283D;   /* ton dérivé : cartes */
  --vv-border:#2A4260;   /* ton dérivé : filets */
  --vv-muted:#9AA7B8;    /* texte secondaire */
  --vv-danger:#FF8A7A;   /* erreurs de formulaire */
  --vv-radius:12px; --vv-radius-sm:8px;
  --vv-space:4px;        /* multiples : 4 8 12 16 24 32 48 64 */
  --vv-font-display:"Space Grotesk",system-ui,sans-serif;
  --vv-font-body:"Inter",system-ui,sans-serif;
}
```

## 2. Composants

### Boutons
| Variante | Style | Usage |
|---|---|---|
| **CTA principal** | Fond Signal, libellé Encre, 700, hauteur ≥ 48 px, rayon 12 | Jouer, S'inscrire, Déposer, Lancer — **1 par écran** |
| Secondaire | Contour Ivoire 1,5 px, libellé Ivoire, fond transparent | Voir les promos, Détails |
| Tertiaire | Lien souligné Ivoire | Annuler, Conditions |
| Danger (rare) | Contour `danger` | Auto-exclusion, clôture de compte |

États du CTA principal :
| État | Rendu |
|---|---|
| Repos | Signal `#C8F53C` |
| Survol | Éclaircissement `#D6FA63`, remontée de 1 px |
| Actif (pressé) | Assombri `#B2DB2B`, retour à 0 px |
| Focus clavier | Anneau Ivoire 2 px + espace 2 px Encre (visible sur tous les fonds) |
| Désactivé | Fond `#2A4260`, libellé `#9AA7B8`, pas d'ombre ; explique pourquoi (ex. « Limite de dépôt atteinte ») |
| Chargement | Libellé conservé + indicateur, largeur fixe |

### Cartes de jeu
- Surface `surface-raised`, rayon 12, bordure `border` 1 px, visuel 4:3 en haut, titre + éditeur dessous.
- Survol : bordure Ivoire, bouton « Jouer » révélé (apparaît aussi au focus et en permanence sur tactile).
- Un seul niveau d'élévation (pas d'ombres multiples).

### Badges
| Badge | Style |
|---|---|
| Live | Pastille Signal 8 px + texte Ivoire « Live » (le seul usage non-bouton du Signal en continu) |
| Nouveau / Populaire | Contour Ivoire, fond transparent, texte Ivoire |
| Offre | Fond Ivoire, texte Encre |
| Âge / jeu responsable | Contour Ivoire, « 18+ », toujours visible en pied de page |

### Formulaires et caisse
Libellé au-dessus du champ, champ fond `surface-raised`, bordure Ivoire à 40 %, focus anneau Ivoire.
Erreur : texte `danger` + icône + message explicite (jamais la couleur seule).

## 3. Structure des pages
**En-tête** (toutes pages) : logo · Casino · Live · Promotions · [solde ou « Connexion »] · **CTA** (« S'inscrire » ou « Déposer »).
**Pied de page** : mentions légales, jeu responsable (limites, pause, auto-exclusion, numéro d'aide local), 18+.

| Page | Structure |
|---|---|
| **Accueil** | Hero (titre ≤ 8 mots, sous-titre, 1 CTA + 1 secondaire) → Rangée « Reprendre » → Catégories → Offre du moment → Pied |
| **Lobby jeux** | Barre recherche + filtres (catégorie, éditeur) → Grille 2/3/4/6 colonnes → Pagination ou chargement progressif |
| **Promotions** | Cartes Ivoire : titre, bénéfice, **conditions résumées en clair**, CTA « Activer l'offre », lien « Conditions complètes » |
| **Caisse / compte** | Bandeau solde + limites → Onglets Dépôt / Retrait / Historique → Formulaire → CTA unique → Rappel de limites |

## 4. Responsive et accessibilité
- Mobile d'abord ; CTA pleine largeur sous 600 px, zone tactile ≥ 48 px.
- Contraste ≥ 4,5 : 1 pour le texte (voir document 01), focus toujours visible.
- `prefers-reduced-motion` : pas de survols animés ni d'apparition en défilement.
- Animations : 150–200 ms, uniquement sur interaction ; aucune boucle infinie.
- Jeu responsable : outils accessibles en 2 clics maximum depuis toute page ; solde et durée de session visibles en jeu.

## 5. Hypothèses et limites
- Pas de composants de jeu eux-mêmes (tables live, slots) : leur UI vient des éditeurs, à encadrer par un cadre sobre Vinvest.
- Valeurs d'états (`#D6FA63`, `#B2DB2B`) choisies à l'œil et à valider en usage.
- Mode clair défini pour caisse/promos ; le reste du site est pensé sombre d'abord.
