# Fiche jeu — Dés Duel (fiche complète, L7)

> **Statut :** ✅ **fiche complète validée par le porteur du projet le 12/12/2026** (décisions D-1 à D-6 du § 10) · fiche courte validée le 6/12/2026 · **Lot :** L7 · **Prérequis :** doc 09 (socle, **§ 14 jeux instantanés**), 04 § 2 septies, 05 § 3 septies, 07, 11 § 2 septies, 13 § V4 sexies.

| | |
|---|---|
| Slug (URL `/jeux/des-duel`) | `des-duel` |
| Nom affiché (modifiable en base) | Dés Duel |
| `engine_type` | `dice` |
| Mode | instantané (une requête, un résultat, une transaction : doc 09 § 14.3) |
| Statut à la fin de L7 | `coming_soon` ; passage à `live` sur accord explicite du porteur du projet (J-12) |

## 1. Principe (en français simple)

Le joueur mise, puis lance **2 dés** face aux **2 dés de la banque**. Le total le plus élevé gagne. Victoire : le joueur reçoit **1,93 fois sa mise** (mise comprise). **Égalité : la mise est rendue.** Défaite : la mise est perdue. Aucun choix à faire en dehors de la mise.

## 2. Règle exacte

Entrées : graine serveur, graine client, nonce (doc 09 § 14.2). Aucun paramètre de pari.

```
d1 = drawInt(6)+1   // joueur, dé 1   (blocs consommés dans cet ordre,
d2 = drawInt(6)+1   // joueur, dé 2    un rejet éventuel passe au bloc suivant)
b1 = drawInt(6)+1   // banque, dé 1
b2 = drawInt(6)+1   // banque, dé 2
P = d1+d2 ; B = b1+b2
P > B  → gagné   : W = ⌊ S × winM100 / 100 ⌋   (winM100 = 193 → ×1,93)
P = B  → égalité : W = ⌊ S × tieM100 / 100 ⌋   (tieM100 = 100 → mise rendue, statut WON à ×1,00)
P < B  → perdu   : W = 0 (LOST)
```

**Probabilités exactes** (énumération des 6⁴ = 1 296 tirages) : gagné **575/1296 = 44,37 %**, égalité **146/1296 = 11,27 %**, perdu **575/1296 = 44,37 %**.
**RTP exact** = `(575 × 193 + 146 × 100) / (1296 × 100)` = **125 575 / 129 600 = 96,894 %** (`rtpBp = 9700` = plafond ; le multiplicateur ×1,94 donnerait 97,34 % > 97 % : refusé par le contrôle de la config, d'où ×1,93). Écart-type d'un pari : ≈ 0,91 × la mise.

Plus grand multiplicateur ×1,93 → **mise maximale effective = `maxBet` = 500 000** (paiement maximal 965 000).

## 3. Configuration (`games.config`, copiée dans chaque pari)

```json
{ "minBet": 250, "maxBet": 500000, "maxPayout": 5000000, "rtpBp": 9700, "winM100": 193, "tieM100": 100 }
```
Tous entiers. `winM100 ∈ [101, 400]`, `tieM100 ∈ [0, 100]`. Le contrôle calcule `(575·winM100 + 146·tieM100) / 129 600` et exige `rtpBp − 50 ≤ RTP ≤ rtpBp` (en points de base).

## 4. Paris (API : doc 05 § 3 septies)

`POST /api/games/des-duel/bets` · corps `{ "stake": 1000 }` · `Idempotency-Key`. Réponse (aucun solde) :

```jsonc
{ "id": "…", "status": "WON", "stake": 1000, "payout": 1930, "m100": 193,
  "params": {}, "result": { "player": [4, 6], "bank": [2, 5], "outcome": "win" },   // "win" | "tie" | "lose"
  "seed": { "index": 1, "commitment": "…", "clientSeed": "…", "nonce": 3 }, "createdAt": "…" }
```
Égalité : `status = "WON"`, `payout = stake`, `m100 = 100`, `outcome = "tie"`. Défaite : `LOST`, `payout = null`, `m100 = 0`.

## 5. Interface (doc 11 § 2 septies)

Surface sombre, mobile d'abord. Un écran : **deux zones « Vos dés » / « Dés de la banque »** (valeurs en chiffres **et** en points, jamais la couleur seule), champ **Mise** (raccourcis 250 · 1 000 · 5 000 · 25 000 · dernière mise), bouton « Lancer les dés · {mise} », panneau « Équité » replié, lien « Vérifier mes parties ». États : prêt · lancer (**1,5 s**, bouton « Passer ») · gagné (« Vous gagnez : {P} contre {B} — +{gain net} FCFA ») · égalité (« Égalité {P} – {B} : mise rendue ») · perdu (« Perdu : {P} contre {B} — −{mise} FCFA ») · erreur · jeu indisponible. Rappel des règles toujours visible (« Le total le plus élevé gagne ; égalité : mise rendue ; gain ×{x} » — **valeurs lues de `GET …/rules`**). `prefers-reduced-motion` : aucun mouvement des dés. Solde relu **après** l'animation. Aucun son.

## 6. Critères d'acceptation (→ tests)

1. **Étant donné** les vecteurs de référence (doc 09 § 14.8-1), **alors** les quatre dés et l'issue de chaque nonce sont ceux du script Python (TypeScript Worker et navigateur), **y compris** un cas où un rejet de `drawInt` décale les blocs (test à `U` injecté).
2. **Étant donné** l'énumération des 1 296 tirages, **alors** 575 victoires, 146 égalités, 575 défaites et RTP exact 125 575/129 600.
3. **Étant donné** une mise de 1 000 et un tirage `4+6` contre `2+5`, **alors** `WON`, `payout = 1 930`, une seule `bet_win` ; `3+3` contre `2+4`, **alors** `WON` à ×1,00, `payout = 1 000`, solde inchangé net ; `1+2` contre `5+5`, **alors** `LOST`, aucune écriture de gain.
4. **Étant donné** une mise de 251 gagnante, **alors** `W = 484` (⌊484,43⌋).
5. **Étant donné** un million de paris simulés, **alors** RTP mesuré à ±4 σ de 96,894 % (σ ≈ 0,909/√N) et fréquences gagné/égalité/perdu à ±4 σ de leurs valeurs exactes.
6. **Étant donné** un corps `{ "stake": 1000, "side": "pile" }` ou tout champ inconnu, **alors** `validation_failed` (schéma strict) ; mise hors bornes → `bet_out_of_range` ; aucun effet, nonce inchangé.
7. **Étant donné** `winM100 = 194` (RTP 97,34 %) ou `winM100 = 150` (RTP 77,8 %), **alors** config refusée, jeu « indisponible » ; 193 accepté.
8. Les critères communs du doc 09 § 14.8 (2 à 10) s'appliquent tels quels.
9. E2E : joueur approvisionné en SQL, jeu `live` le temps du test (puis remis à son statut d'origine), plusieurs lancers jusqu'à un gain **et** une perte, affichage des dés cohérent avec la réponse, `/verifier` confirme après rotation, thèmes encre et indigo, aucune erreur console.

## 7. Cas limites

| Cas | Comportement |
|---|---|
| Égalité | mise rendue : écriture `bet_win` de `S`, statut `WON`, `m100 = 100` (pas de statut distinct) |
| Rejet du tirage (`U ≥ limit`) | bloc suivant, comme défini au doc 09 § 14.2 ; vérifié par injection (jamais observé en pratique) |
| Réponse perdue, double clic, solde insuffisant, config modifiée | comme Pile ou Face § 7 |

## 8. Hors périmètre (L7)

Choix du nombre de dés, paris sur le total, plusieurs lancers, mode automatique (J-10), duel contre un autre joueur.

## 9. Constaté à l'implémentation

- Code partagé : `packages/shared/src/games/dice.ts` (`resolveDice`, tirage de 4 dés, égalité = ×1,00 payée `WON`, RTP exact par énumération des 6⁴ cas : 97,00 %) ; écran `Dice.svelte` (1,5 s, « Passer »).
- Une égalité est enregistrée `WON` avec `payout = stake` (mise rendue) : I6c reste vrai sans cas particulier.
- Test : `games.instant.test.ts`, vecteurs Python indépendants, simulation 1 M de paris, E2E `zz-jeux-instantanes.spec.ts`. Le jeu reste `coming_soon` (J-12).

## 10. Décisions à valider (propres à Dés Duel)

| N° | Proposition | Statut |
|---|---|---|
| D-1 | **2 dés à 6 faces** de chaque côté ; le total le plus élevé gagne. | ✅ |
| D-2 | **Égalité : mise rendue** (`WON` à ×1,00), sans relance. | ✅ |
| D-3 | **Gain ×1,93** (`winM100 = 193`) → RTP exact **96,894 %** (×1,94 dépasserait 97 %). Le RTP « 97 % » est un plafond pour ce jeu. | ✅ |
| D-4 | **Mise 250 à 500 000 XOF** (G-1) ; paiement max. 965 000 XOF. | ✅ |
| D-5 | Ordre des tirages **joueur d1, d2, banque d1, d2** (fixé pour la vérification). | ✅ |
| D-6 | Animation de **1,5 s**, « Passer », solde relu **après** l'animation ; aucun son. | ✅ |

## 11. Interdits

- Ne jamais calculer ni deviner le résultat côté client ; ne jamais animer avant la réponse du serveur.
- Ne jamais coder en dur mise, multiplicateurs, RTP ou nom du jeu.
- Ne jamais relancer en cas d'égalité ni modifier l'ordre des tirages (la vérification publique en dépend).
- Ne jamais régler hors `settleBet` ni écrire dans `ledger_*` hors `postEntry()`.
