# Fiche jeu — Pile ou Face (fiche complète, L7)

> **Statut :** ✅ **fiche complète validée par le porteur du projet le 12/12/2026** (décisions P-1 à P-5 du § 10) · fiche courte validée le 6/12/2026 · **Lot :** L7 · **Prérequis :** doc 09 (socle, **§ 14 jeux instantanés**), 04 § 2 septies, 05 § 3 septies, 07, 11 § 2 septies, 13 § V4 sexies.

| | |
|---|---|
| Slug (URL `/jeux/pile-ou-face`) | `pile-ou-face` |
| Nom affiché (modifiable en base) | Pile ou Face |
| `engine_type` | `coinflip` |
| Mode | instantané (une requête, un résultat, une transaction : doc 09 § 14.3) |
| Statut à la fin de L7 | `coming_soon` ; passage à `live` par `UPDATE games` sur accord explicite du porteur du projet (J-12) |

## 1. Principe (en français simple)

Le joueur choisit **Pile** ou **Face** et mise. Le serveur lance la pièce. Si le côté choisi sort, le joueur reçoit **1,94 fois sa mise** (mise comprise) ; sinon il perd sa mise. Deux issues équiprobables, un seul multiplicateur.

## 2. Règle exacte

Entrées : graine serveur, graine client, nonce (doc 09 § 14.2), paramètre `side ∈ {"pile","face"}`.

```
c = drawInt(2)                 // un seul tirage, bloc 0 : 0 → « pile », 1 → « face »
gagné  ⇔  side == côté(c)      // P = 1/2 exactement
W      = ⌊ S × winM100 / 100 ⌋ // winM100 = 194 → ×1,94 ; sinon W = 0 (LOST)
```

- **RTP exact = `winM100 / 200` = 97,00 %** (`rtpBp = 9700`, tolérance de la config : `[9650, 9700]`, doc 09 § 14.4). L'arrondi à l'entier inférieur du paiement ne joue **jamais** en faveur du joueur : perte moyenne ≤ 0,5 XOF par gain (ex. mise 251 → `W = 486`, pas 486,94).
- Plus grand multiplicateur ×1,94 → **mise maximale effective = `maxBet` = 500 000** (paiement maximal 970 000 ≤ 5 000 000).
- Aucun tirage supplémentaire, aucun choix qui change la probabilité : choisir « pile » ou « face » est **sans effet** sur les chances (le texte d'aide le dit).

## 3. Configuration (`games.config`, instantané copié dans chaque pari)

```json
{ "minBet": 250, "maxBet": 500000, "maxPayout": 5000000, "rtpBp": 9700, "winM100": 194 }
```
Tous entiers. `winM100 ∈ [101, 199]` ; refus si `winM100 / 2 > rtpBp / 100` (RTP exact au-delà du plafond) ou `< rtpBp / 100 − 0,50`.

## 4. Paris (API : doc 05 § 3 septies)

`POST /api/games/pile-ou-face/bets` · corps `{ "stake": 1000, "side": "pile" }` · `Idempotency-Key`. Réponse (aucun solde) :

```jsonc
{ "id": "…", "status": "WON", "stake": 1000, "payout": 1940, "m100": 194,
  "params": { "side": "pile" }, "result": { "side": "pile" },
  "seed": { "index": 1, "commitment": "…", "clientSeed": "…", "nonce": 7 }, "createdAt": "…" }
```
`status = "LOST"`, `payout = null`, `m100 = 0` si perdu. `GET /api/games/pile-ou-face/bets?limit=20` : mes derniers paris.

## 5. Interface (doc 11 § 2 septies)

Surface sombre, mobile d'abord. Un écran : **deux grands boutons « Pile » / « Face »** (radio, aucun présélectionné), champ **Mise** (raccourcis 250 · 1 000 · 5 000 · 25 000 · dernière mise, filtrés par les limites du serveur), bouton « Lancer · {mise} » désactivé tant que côté ou mise sont invalides, engagement (`commitment`) et graine client dans un panneau « Équité » replié, « Vérifier mes parties » → `/verifier`. États : prêt · lancement (pièce, **1,2 s**, bouton « Passer ») · gagné (« Gagné : +{gain net} FCFA ») · perdu (« Perdu : −{mise} FCFA ») · erreur (message du catalogue d'erreurs, « Réessayer ») · jeu indisponible. Les 10 derniers résultats (pastilles « P »/« F » **avec texte**, jamais la couleur seule). `prefers-reduced-motion` : aucune rotation, résultat immédiat. Le **solde n'est relu qu'après la fin de l'animation**. Aucun son. Aucun texte juridique.

## 6. Critères d'acceptation (→ tests)

1. **Étant donné** les vecteurs de référence (doc 09 § 14.8-1), **alors** `side` obtenu = celui du script Python pour chaque nonce (TypeScript Worker et navigateur).
2. **Étant donné** une mise de 1 000, `side = pile` et un tirage « pile », **alors** `WON`, `payout = 1 940`, `m100 = 194`, `user_cash` +940 net, une seule `bet_stake` et une seule `bet_win` ; tirage « face » → `LOST`, aucune écriture de gain.
3. **Étant donné** une mise de 250 gagnante, **alors** `W = 485` ; une mise de 251, **alors** `W = 486`.
4. **Étant donné** `drawInt(2)` aux bornes (`U = 0`, `U = 2⁵³ − 1`), **alors** « pile » puis « face » (bit de poids faible), jamais de rejet.
5. **Étant donné** un million de paris simulés (PRNG injecté, graine `PROPERTY_SEED`), **alors** RTP mesuré à ±4 σ de 97,00 % (σ = 0,97/√N) et part de « pile » à ±4 σ de 50 %.
6. **Étant donné** `side` absent, en majuscules, `"heads"` ou un nombre, ou une mise `250.5`, `"1000"`, `-1`, **alors** `validation_failed` ; mise < 250 ou > 500 000 → `bet_out_of_range` ; aucun effet, nonce inchangé.
7. **Étant donné** une `winM100` de config de 196 (RTP 98 %) ou de 160 (80 %), **alors** le jeu est « indisponible » (config refusée) ; 194 accepté.
8. Les critères communs du doc 09 § 14.8 (2 à 10) s'appliquent tels quels.
9. E2E : joueur approvisionné en SQL, jeu passé `live` le temps du test puis **remis à son statut d'origine**, mise des deux côtés jusqu'à voir un gain et une perte, solde relu cohérent avec le grand livre, `/verifier` confirme les paris après rotation, thèmes encre et indigo lisibles, aucune erreur console.

## 7. Cas limites

| Cas | Comportement |
|---|---|
| Réponse perdue (réseau coupé après `COMMIT`) | le joueur relit `GET …/bets` ; rejouer la même `Idempotency-Key` renvoie le même résultat |
| Double clic « Lancer » | une requête effective (même clé), un seul pari |
| Solde insuffisant | `insufficient_funds`, rien d'écrit, nonce inchangé |
| Config modifiée pendant un pari | le pari en cours utilise la config lue dans sa transaction ; la suivante s'applique au pari suivant |
| Jeu passé en `maintenance` | plus de nouveau pari ; aucun pari en cours à terminer (instantané) |

## 8. Hors périmètre (L7)

Quitte ou double, séries, paris multiples, choix du multiplicateur, mode automatique (J-10), classements.

## 9. Constaté à l'implémentation

- Code partagé : `packages/shared/src/games/coinflip.ts` (`resolveCoinflip`, RTP exact par énumération : 0,5 × 1,94 = 97,00 %) ; API : `placeInstantBet` (`apps/api/src/games/instant.ts`) ; écran `lib/engines/instant/Coinflip.svelte` (animation 1,2 s, « Passer », solde relu après l'animation).
- Test : `games.instant.test.ts` (pari, rejeu, bornes), simulation statistique dans `packages/shared` (tolérance 50 pb), E2E `zz-jeux-instantanes.spec.ts`.
- Le jeu reste `coming_soon` (J-12) ; les tests et l'E2E le passent `live` le temps du test puis restaurent son statut par `UPDATE`.

## 10. Décisions à valider (propres à Pile ou Face)

| N° | Proposition | Statut |
|---|---|---|
| P-1 | Multiplicateur **×1,94** (`winM100 = 194`) → RTP exact **97,00 %**. | ✅ |
| P-2 | **Mise 250 à 500 000 XOF** (G-1) ; paiement max. 970 000 XOF, sous le plafond de 5 000 000. | ✅ |
| P-3 | Libellés **« Pile » / « Face »**, côté **sans effet** sur les probabilités (texte d'aide). | ✅ |
| P-4 | Animation de **1,2 s**, bouton « Passer », solde relu **après** l'animation ; aucun son. | ✅ |
| P-5 | **Aucun pari multiple, quitte ou double ni série** au MVP. | ✅ |

## 11. Interdits

- Ne jamais calculer ni deviner le résultat côté client ; ne jamais animer avant d'avoir reçu la réponse du serveur.
- Ne jamais coder en dur mise, multiplicateur, RTP ou nom du jeu (`games.config` et `games` sont la source).
- Ne jamais présélectionner un côté, ni suggérer qu'un côté est « plus probable ».
- Ne jamais régler hors `settleBet` ni écrire dans `ledger_*` hors `postEntry()`.
