# Fiche jeu — Chasse au trésor

> **Statut :** ⏳ fiche **courte** (L2), en attente de validation · fiche complète à rédiger avant **L7**.

| | |
|---|---|
| Slug (URL `/jeux/chasse-au-tresor`) | `chasse-au-tresor` |
| Nom affiché (placeholder, modifiable en base) | Chasse au trésor |
| `engine_type` | `mines` |
| Mode | instantané en plusieurs étapes (état de manche conservé côté serveur) |
| Lot de développement | L7 |
| Statut au lancement du catalogue | `coming_soon` |

## Principe (en français simple)

Une grille de cases cache des pièges. Le joueur mise, révèle des cases une à une et peut encaisser à tout moment ; révéler un piège fait perdre la mise. L'emplacement des pièges est tiré côté serveur et jamais envoyé au client avant la révélation.

## Décisions à prendre avant L7 (fiche complète)

- Taille de la grille et nombre de pièges (fixes ou au choix)
- Formule du multiplicateur par case révélée et RTP visé
- Mise minimale et maximale
- Reprise d'une manche interrompue

## À faire en L2 pour ce jeu

- Apparaître dans le catalogue (carte) et avoir sa page « Bientôt disponible », **sans aucun moteur**.
- Rien d'autre : pas de mise, pas de tirage, pas de règle.

## Interdits

- Ne pas inventer de règle, de probabilité ni de RTP : décider avec le porteur du projet.
- Ne jamais calculer ni deviner un résultat côté client.
