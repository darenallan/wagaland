# Fiche jeu — Chasse au trésor (fiche complète, L7)

> **Statut :** ✅ **fiche complète validée par le porteur du projet le 12/12/2026** (décisions C-1 à C-10 du § 11) · fiche courte validée le 6/12/2026 · **Lot :** L7 · **Prérequis :** doc 09 (socle, **§ 14 jeux instantanés, dont § 14.5 paris multi-étapes**), 04 § 2 septies, 05 § 3 septies, 07, 11 § 2 septies, 13 § V4 sexies.

| | |
|---|---|
| Slug (URL `/jeux/chasse-au-tresor`) | `chasse-au-tresor` |
| Nom affiché (modifiable en base) | Chasse au trésor |
| `engine_type` | `mines` |
| Mode | instantané **en plusieurs étapes** : un pari reste ouvert (`PLACED`) entre deux actions, état gardé en base |
| Statut à la fin de L7 | `coming_soon` ; passage à `live` sur accord explicite du porteur du projet (J-12) |

## 1. Principe (en français simple)

Une grille de **25 cases** (5 × 5) cache des **pièges**. Le joueur choisit combien de pièges (**1, 3, 5 ou 10**) et mise. Il révèle des cases une à une : chaque **trésor** trouvé fait monter le multiplicateur ; il peut **encaisser à tout moment** (après au moins une case). S'il révèle un **piège**, il perd sa mise. Plus il y a de pièges, plus chaque case rapporte, et plus le risque est grand. Le serveur tire l'emplacement des pièges dès la mise et ne le révèle qu'à la fin de la partie.

## 2. Règle exacte

Entrées : graine serveur, graine client, nonce (doc 09 § 14.2) ; paramètres `stake` et `mines ∈ mineChoices` (config).

**Emplacement des pièges** (mélange de Fisher–Yates partiel, `N = 25`, `m` pièges) :
```
cells = [0, 1, …, 24]
pour i de 0 à m−1 :  j = i + drawInt(N − i) ;  échanger cells[i] et cells[j]
pièges = cells[0 .. m−1]          // un ensemble de m cases distinctes, uniforme parmi C(25, m)
```
Les cases sont numérotées ligne par ligne (`0` = en haut à gauche, colonne = `case mod 5`). Le tirage est fait **à chaque action** à partir de la graine (rien du résultat n'est stocké en clair ; l'état stocké est seulement la liste des cases révélées).

**Multiplicateur après `k` trésors** (`1 ≤ k ≤ 25 − m`), en centièmes, entiers (BigInt) :
```
m100(k, m) = ⌊ rtpBp × C(25, k) / ( 100 × C(25 − m, k) ) ⌋
```
C'est le multiplicateur « équitable » `1/P(survivre k cases)` réduit de 3 %, arrondi **vers le bas** : espérance **identique quelle que soit la stratégie** (encaisser à 1, 3 ou 10 cases rapporte le même en moyenne, au maximum 97,00 %). Après arrondi, le RTP **exact de chaque palier** est compris entre **96,25 % et 97,00 %** (vérifié pour tous les `m` et `k` ; contrôlé à chaque lecture de la config, tolérance 100 pb).

| Pièges `m` | `k = 1` | 2 | 3 | 4 | 5 | Cases sûres max. |
|---|---|---|---|---|---|---|
| 1 | ×1,01 | ×1,05 | ×1,10 | ×1,15 | ×1,21 | 24 |
| 3 | ×1,10 | ×1,25 | ×1,44 | ×1,67 | ×1,95 | 22 |
| 5 | ×1,21 | ×1,53 | ×1,95 | ×2,53 | ×3,32 | 20 |
| 10 | ×1,61 | ×2,77 | ×4,90 | ×8,98 | ×17,16 | 15 |

(valeurs en centièmes : m = 1 → 101, 105, 110, 115, 121 ; m = 3 → 110, 125, 144, 167, 195 ; m = 5 → 121, 153, 195, 253, 332 ; m = 10 → 161, 277, 490, 898, 1716. Le serveur publie la table complète par `GET …/rules` ; le front ne calcule aucun multiplicateur.)

**Paiement** : `W = ⌊ S × m100(k, m) / 100 ⌋`. Piège révélé : `LOST`, aucune écriture de gain.

**Fin d'une partie** — elle se termine (état final, règlement dans la même transaction) quand :
1. le joueur **révèle un piège** → `LOST` ; la disposition complète est alors révélée ;
2. le joueur **encaisse** (`k ≥ 1`) → `WON` à `m100(k, m)` ;
3. **encaissement automatique au plafond** : après un trésor, si `⌊S × m100(k+1, m) / 100⌋ > maxPayout` **ou** `k = 25 − m` (toutes les cases sûres trouvées), la partie est encaissée automatiquement à `m100(k, m)` (arrêt légitime : le RTP reste exact, **aucun paiement n'est tronqué**, doc 09 § 14.4) ;
4. **inactivité** : sans action depuis `openTtlMs` (1 h), le cron `*/5` règle la partie : `k ≥ 1` → `WON` à `m100(k, m)` ; `k = 0` → `REFUNDED` (mise rendue, `bet_refund`).

Exemple de plafond : mise 500 000, 10 pièges : `k = 4` → ×8,98 = 4 490 000 ; le palier suivant (×17,16 = 8 580 000) dépasserait 5 000 000 → **encaissement automatique à ×8,98, `W = 4 490 000`** dès la 4ᵉ case sûre.
Un pari est refusé (`bet_out_of_range`) si `⌊S × m100(1, m) / 100⌋ > maxPayout` (aucune des valeurs par défaut n'y conduit : mise maximale effective = `maxBet` = 500 000 pour `m ∈ {1, 3, 5, 10}`).

## 3. Configuration (`games.config`, copiée dans chaque pari)

```json
{ "minBet": 250, "maxBet": 500000, "maxPayout": 5000000, "rtpBp": 9700,
  "cells": 25, "columns": 5, "mineChoices": [1, 3, 5, 10], "defaultMines": 3, "openTtlMs": 3600000 }
```
`cells ∈ [9, 49]` et multiple de `columns` (`columns ∈ [3, 7]`) ; `mineChoices` : 1 à 6 entiers distincts dans `[1, cells − 1]` ; `defaultMines ∈ mineChoices` ; `openTtlMs ∈ [300 000, 86 400 000]`. Contrôle de la config : pour chaque `m ∈ mineChoices` et chaque `k`, RTP exact du palier `≤ rtpBp` et `≥ rtpBp − 100 pb`, et `m100(k, m) < 2 000 000 000` (colonne `integer`).

## 4. Parties (API : doc 05 § 3 septies)

| Route | Effet |
|---|---|
| `POST /api/games/chasse-au-tresor/bets` | **ouvre** la partie : `{ "stake": 1000, "mines": 3 }` + `Idempotency-Key` ; mise débitée, graine/nonce consommés ; `201` |
| `GET …/bets/open` | partie ouverte du joueur (reprise après rechargement, coupure ou changement d'appareil) ou `{ "bet": null }` |
| `POST …/bets/:id/reveal` | `{ "cell": 7 }` : révèle une case ; renvoie l'état (ouvert) ou le résultat final |
| `POST …/bets/:id/cashout` | encaisse (`k ≥ 1`) ; renvoie le résultat final |

```jsonc
// partie ouverte (aucune information sur les pièges)
{ "id": "…", "status": "PLACED", "stake": 1000, "params": { "mines": 3 },
  "state": { "picks": [4, 12], "currentM100": 125, "currentPayout": 1250, "nextM100": 144, "canCashOut": true },
  "seed": { "index": 1, "commitment": "…", "clientSeed": "…", "nonce": 9 }, "createdAt": "…" }
// partie terminée (la disposition est révélée à ce moment-là seulement)
{ "id": "…", "status": "LOST", "stake": 1000, "payout": null, "m100": 0, "params": { "mines": 3 },
  "result": { "picks": [4, 12, 18], "hit": 18, "mines": [18, 2, 21] }, "seed": { … } }
```
`mines` (ordre du tirage) est donné pour la vérification ; `GET …/bets?limit=20` liste mes dernières parties terminées.

**Concurrence et idempotence** : chaque action verrouille la partie (`FOR UPDATE … WHERE status = 'PLACED'`). Révéler une case **déjà révélée** renvoie l'état courant sans effet ; encaisser une partie déjà encaissée renvoie le résultat final (même réponse) ; révéler ou encaisser une partie terminée par un autre moyen → `409 bet_closed` ; partie inconnue ou d'un autre joueur → `404 bet_not_found` (même réponse) ; encaisser sans case révélée → `409 cashout_unavailable` ; une seconde partie ouverte → `409 bet_in_progress` ; case hors `[0, cells − 1]` ou non entière, ou `mines ∉ mineChoices` → `422 validation_failed`.

## 5. Interface (doc 11 § 2 septies)

Surface sombre, mobile d'abord. **Avant la partie** : choix du nombre de pièges (radios issues de `rules`, défaut `defaultMines`), champ **Mise** (raccourcis 250 · 1 000 · 5 000 · 25 000 · dernière mise), tableau « Gains par case » replié, bouton « Commencer · {mise} », panneau « Équité » (engagement, graine client). **Pendant** : grille 5 × 5 de boutons (≥ 48 px, `aria-label` « Case 7 sur 25, non révélée »), affichage du **multiplicateur actuel**, du **gain actuel** et du **prochain palier**, bouton « Encaisser {gain} FCFA » (désactivé tant qu'aucune case n'est révélée), message « Si vous quittez la page, votre partie reste ouverte pendant {durée} puis est encaissée automatiquement ». **Fin** : « Perdu : piège ! −{mise} FCFA » avec toute la disposition dévoilée (icône **et** libellé « Piège » / « Trésor », jamais la couleur seule), ou « Encaissé à ×{m} : +{gain net} FCFA ». Reprise : au chargement, `GET …/bets/open` rétablit la grille. Annonces `aria-live="polite"` à chaque case révélée et à la fin ; clavier : Tab/Entrée sur les cases, flèches facultatives ; `prefers-reduced-motion` : aucune animation de retournement. Solde relu **après** chaque règlement. Aucun son.

## 6. Critères d'acceptation (→ tests)

1. **Étant donné** les vecteurs de référence (doc 09 § 14.8-1), **alors** la disposition des pièges de chaque nonce et chaque `m ∈ {1, 3, 5, 10}` est celle du script Python (TypeScript Worker et navigateur) ; `m` cases distinctes dans `[0, 24]`.
2. **Étant donné** les paliers, **alors** `m100(k, m)` vaut exactement les valeurs du tableau du § 2 pour `k = 1 à 5` ; pour **tous** `m ∈ {1, 3, 5, 10}` et `k`, le RTP exact du palier (rationnel) est dans `[96,0 % ; 97,0 %]` et `m100` croît strictement.
3. **Étant donné** une mise de 1 000 et 3 pièges, **quand** la partie s'ouvre, **alors** `user_cash` −1 000, une `bet_stake`, statut `PLACED`, et **aucune réponse** ne contient une position de piège ; après 2 trésors, `currentM100 = 125`, `currentPayout = 1 250`.
4. **Étant donné** 2 trésors révélés, **quand** le joueur encaisse, **alors** `WON`, `cashed_m100 = 125`, `payout = 1 250`, une seule `bet_win` ; un second encaissement renvoie le même résultat sans nouvelle écriture.
5. **Étant donné** une case piégée révélée, **alors** `LOST`, aucune écriture de gain, `result.mines` contient exactement `m` cases dont `hit`, et la partie ne peut plus changer.
6. **Étant donné** une mise de 500 000 et 10 pièges, **alors** après la 4ᵉ case sûre l'encaissement est **automatique** à ×8,98 (`W = 4 490 000`) ; **étant donné** `k = 25 − m` (toutes les cases sûres), **alors** encaissement automatique ; **étant donné** une config où `⌊S × m100(1) / 100⌋ > maxPayout`, **alors** `bet_out_of_range` à l'ouverture.
7. **Étant donné** une partie ouverte, **quand** le client recharge la page, **alors** `GET …/bets/open` rend les mêmes cases révélées et les mêmes valeurs ; **étant donné** un second `POST …/bets`, **alors** `bet_in_progress` ; **étant donné** `POST /api/seeds/rotate`, **alors** `seed_in_use`.
8. **Étant donné** `reveal` de la même case ×5 en parallèle, **alors** une seule case enregistrée ; **étant donné** `reveal` et `cashout` simultanés, **alors** un seul règlement, état cohérent (la case est comptée avant l'encaissement ou l'encaissement a lieu avant elle), pas de double écriture, I6b et I6c verts.
9. **Étant donné** une partie ouverte depuis plus de `openTtlMs` avec 3 trésors, **quand** le cron passe (deux fois), **alors** `WON` à `m100(3, m)` une seule fois ; avec 0 trésor → `REFUNDED` une seule fois, `user_cash` restitué.
10. **Étant donné** `games.status = 'maintenance'`, **alors** aucune nouvelle partie, mais les parties ouvertes se jouent et se règlent normalement.
11. **Étant donné** un million de parties simulées par `m ∈ {1, 3, 5, 10}` et par stratégie « encaisser après `k` trésors » (`k = 1, 2, 3, 5` et « tout »), **alors** le RTP mesuré est à ±4 σ du RTP exact du palier (σ = `m100/100 · √(p(1−p)) / √N`, `p = C(25−m,k)/C(25,k)`), et chaque case est un piège avec la fréquence `m/25` à ±4 σ.
12. **Étant donné** `cell = -1, 25, 3.5, "7"` ou `mines = 2` (hors choix), **alors** `validation_failed`, aucun effet.
13. Les critères communs du doc 09 § 14.8 (2 à 11) s'appliquent tels quels.
14. E2E : joueur approvisionné en SQL, jeu `live` le temps du test (puis remis à son statut d'origine) ; ouverture, une case, rechargement (reprise), encaissement ; une seconde partie perdue sur un piège ; disposition révélée ; `/verifier` confirme la disposition après rotation ; thèmes encre et indigo ; navigation au clavier ; aucune erreur console.

## 7. Cas limites

| Cas | Comportement |
|---|---|
| Coupure réseau après une case | la partie est en base : reprise par `GET …/bets/open` ; rejouer `reveal` renvoie l'état |
| Plusieurs onglets / appareils | même partie (par joueur) ; les actions se sérialisent (verrou de la partie) |
| Abandon | encaissée au palier atteint après `openTtlMs` (ou mise rendue si aucune case) ; le joueur en est informé à son retour (`GET …/bets` : le règlement est visible) |
| Rotation de graine | refusée tant qu'une partie est ouverte (`seed_in_use`) |
| Config modifiée en cours de partie | la partie garde la config de son ouverture (instantané) |

## 8. Hors périmètre (L7)

Choix de la taille de grille, pièges « surprise », paris multiples, encaissement partiel, mode automatique (J-10), sons.

## 9. Constaté à l'implémentation

- Code partagé : `packages/shared/src/games/mines.ts` (palier = ⌊rtp × C(25,k) / C(25−m,k)⌋ en entiers) ; API : `openMinesBet`, `revealCell`, `cashOut`, `settleStaleOpenBets` (cron `*/5`). La disposition des pièges est **recalculée à chaque action** depuis la graine (jamais stockée tant que la partie est ouverte ; `GET …/bets/open` ne contient aucune information sur les pièges). Une partie ouverte par joueur et par jeu (`bets_one_open_instant`).
- Encaissement automatique si le palier suivant dépasserait `maxPayout` ou si la grille est complète ; abandon après `openTtlMs` (1 h) : `WON` au palier atteint (≥ 1 case), sinon `REFUNDED` (`bet.expired`). Le rafraîchissement de page reprend la partie ouverte (E2E).
- Mise maximale effective = min(`maxBet`, ⌊maxPayout × 100 / ×maxpalier⌋), affichée dans l'écran avant l'ouverture ; tolérance de RTP 100 pb (simulation 1 M de parties).
- Test : `games.mines.test.ts` (12 tests dont vérification), `games.instant.concurrency.test.ts`, E2E `zz-jeux-instantanes.spec.ts`. Le jeu reste `coming_soon` (J-12).

## 10. Schéma et jobs propres au jeu

- Colonnes de `bets` pour cette partie : `params = {"mines": m}` (immuable), `result = {"picks": […]}` tant que ouverte (modifiable, `touched_at` mis à jour à chaque action), résultat final à la fin (doc 04 § 2 septies).
- Cron `*/5` (`runGameJobs`) : `settleStaleOpenBets` règle les parties dont `touched_at < now() − openTtlMs` (§ 2, fin n° 4), par `settleBet` (garde `WHERE status = 'PLACED'`), journal `bet.expired` (jamais de graine ni de numéro en clair).

## 11. Décisions à valider (propres à Chasse au trésor)

| N° | Proposition | Statut |
|---|---|---|
| C-1 | Grille **5 × 5 (25 cases)** fixe (en configuration, 9 à 49 cases). | ✅ |
| C-2 | Nombre de pièges **au choix : 1, 3, 5 ou 10** (défaut 3). | ✅ |
| C-3 | Multiplicateur `⌊ rtpBp·C(25,k) / (100·C(25−m,k)) ⌋` : **97 % au plus**, **96,25 % au pire** par palier, même espérance quelle que soit la stratégie. | ✅ |
| C-4 | **Mise 250 à 500 000 XOF** (G-1) ; paiement max. 5 000 000. | ✅ |
| C-5 | **Au moins 1 case révélée** avant d'encaisser (sinon `cashout_unavailable`) ; aucune annulation d'une partie ouverte. | ✅ |
| C-6 | **Encaissement automatique** quand le palier suivant dépasserait 5 000 000 XOF ou quand toutes les cases sûres sont trouvées (aucun paiement tronqué). | ✅ |
| C-7 | **Reprise** : la partie ouverte est conservée en base ; après **1 h** d'inactivité elle est **encaissée au palier atteint** (mise rendue si aucune case). | ✅ |
| C-8 | **Une seule partie ouverte** par joueur ; rotation de graine refusée pendant ce temps. | ✅ |
| C-9 | Disposition par **Fisher–Yates partiel** (ordre de tirage fixé pour la vérification), recalculée à chaque action, jamais stockée. | ✅ |
| C-10 | Disposition **révélée seulement à la fin** ; aucun son ; pièges et trésors identifiés par icône **et** texte. | ✅ |

## 12. Interdits

- Ne jamais envoyer, journaliser ni stocker (hors `result` final) la position d'un piège tant que la partie est ouverte ; ne jamais la déduire côté client.
- Ne jamais coder en dur la taille de la grille, les choix de pièges, un multiplicateur, la mise ou le nom du jeu.
- Ne jamais accepter une case, un multiplicateur ou un horodatage décidés par le client ; ne jamais tronquer un paiement (refuser la mise ou encaisser automatiquement).
- Ne jamais régler hors `settleBet` ni écrire dans `ledger_*` hors `postEntry()` ; ne jamais laisser deux règlements d'une même partie.
