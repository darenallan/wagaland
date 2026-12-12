# 10 — Jeux : fiches (courtes en L2, complètes en L6 et L7)

> **Statut :** ✅ **validé par le porteur du projet le 6/12/2026** · **Lot :** L2 · **Prérequis :** docs 01 (DF-05, DF-17), 04 § 2 bis, 05 § 3 bis.
> **Mise à jour (8/12/2026) :** la fiche d'**Envol** est désormais **complète** (L6, [`envol.md`](envol.md), validée le 8/12/2026) ; le socle commun est le [doc 09](../09-socle-jeux.md). Les 4 autres restent des fiches courtes jusqu'à L7.
> **Mise à jour (11/12/2026) :** les 4 autres fiches sont désormais **complètes** (L7) — ✅ **validées le 12/12/2026 et livrées en L7 (les 4 jeux restent `coming_soon`, J-12)** ; le socle des jeux instantanés est le [doc 09 § 14](../09-socle-jeux.md).
> **Périmètre :** ces fiches fixent seulement **l'identité** de chaque jeu (ce que le catalogue affiche) et la **liste des décisions à prendre avant son lot**. **Aucune règle, formule, probabilité ni RTP n'est décidée ici** : les fiches complètes (formule du résultat et du gain, table des paiements, RTP, cas limites) sont rédigées et validées **avant L6 (Envol) et L7 (les 4 autres)**. Ne rien coder de ces règles en L2.

## Principes communs (DF-05)

- Jeux « maison » : aucun moteur ni fournisseur externe.
- **Le résultat d'une partie est toujours calculé côté serveur** ; le client n'affiche que ce que le serveur annonce.
- Les montants sont des entiers XOF (doc 01) et passent par le grand livre (L3).
- Le catalogue ne connaît que `slug`, `name`, `tagline`, `engine_type`, `status` (doc 04 § 2 bis). Le front **ne code en dur aucun nom de jeu** : il suit la base.

## Récapitulatif

| Slug | Nom (placeholder) | `engine_type` | Mode | Lot |
|---|---|---|---|---|
| `envol` | Envol | `crash` | temps réel | L6 |
| `des-duel` | Dés Duel | `dice` | instantané | L7 |
| `la-roue` | La Roue | `wheel` | instantané | L7 |
| `pile-ou-face` | Pile ou Face | `coinflip` | instantané | L7 |
| `chasse-au-tresor` | Chasse au trésor | `mines` | instantané en plusieurs étapes | L7 |

## Fiches

- [Envol](envol.md)
- [Dés Duel](des-duel.md)
- [La Roue](la-roue.md)
- [Pile ou Face](pile-ou-face.md)
- [Chasse au trésor](chasse-au-tresor.md)

## Interdits

- Pas de règle, formule ou RTP **inventés** : chaque valeur d'une fiche complète est une décision numérotée validée par le porteur du projet.
- Aucun nom de jeu codé en dur dans le front ou l'API (la base est la source).
