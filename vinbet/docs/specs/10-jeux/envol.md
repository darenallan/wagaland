# Fiche jeu — Envol

> **Statut :** ⏳ fiche **courte** (L2), en attente de validation · fiche complète à rédiger avant **L6**.

| | |
|---|---|
| Slug (URL `/jeux/envol`) | `envol` |
| Nom affiché (placeholder, modifiable en base) | Envol |
| `engine_type` | `crash` |
| Mode | temps réel (Durable Object par salle, DF-17) |
| Lot de développement | L6 |
| Statut au lancement du catalogue | `coming_soon` |

## Principe (en français simple)

Une manche collective : un multiplicateur part de ×1,00 et monte ; il « s'envole » (fin de manche) à un point tiré par le serveur. Le joueur mise avant le départ et encaisse quand il veut ; s'il n'a pas encaissé avant la fin, la mise est perdue.

## Décisions à prendre avant L6 (fiche complète)

- Phases et durées (attente des mises, vol, résultat)
- Courbe de croissance du multiplicateur et formule du point d'arrêt (preuve d'équité vérifiable)
- RTP visé, mise minimale et maximale
- Encaissement automatique à un multiplicateur choisi
- Protocole WebSocket et reprise après coupure

## À faire en L2 pour ce jeu

- Apparaître dans le catalogue (carte) et avoir sa page « Bientôt disponible », **sans aucun moteur**.
- Rien d'autre : pas de mise, pas de tirage, pas de règle.

## Interdits

- Ne pas inventer de règle, de probabilité ni de RTP : décider avec le porteur du projet.
- Ne jamais calculer ni deviner un résultat côté client.
