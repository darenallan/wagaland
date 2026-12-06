# Fiche jeu — Pile ou Face

> **Statut :** ⏳ fiche **courte** (L2), en attente de validation · fiche complète à rédiger avant **L7**.

| | |
|---|---|
| Slug (URL `/jeux/pile-ou-face`) | `pile-ou-face` |
| Nom affiché (placeholder, modifiable en base) | Pile ou Face |
| `engine_type` | `coinflip` |
| Mode | instantané |
| Lot de développement | L7 |
| Statut au lancement du catalogue | `coming_soon` |

## Principe (en français simple)

Le joueur choisit un côté et mise ; la pièce est tirée côté serveur. Deux issues, un seul multiplicateur de gain.

## Décisions à prendre avant L7 (fiche complète)

- Multiplicateur de gain (inférieur à ×2 pour porter la marge) et RTP visé
- Mise minimale et maximale

## À faire en L2 pour ce jeu

- Apparaître dans le catalogue (carte) et avoir sa page « Bientôt disponible », **sans aucun moteur**.
- Rien d'autre : pas de mise, pas de tirage, pas de règle.

## Interdits

- Ne pas inventer de règle, de probabilité ni de RTP : décider avec le porteur du projet.
- Ne jamais calculer ni deviner un résultat côté client.
