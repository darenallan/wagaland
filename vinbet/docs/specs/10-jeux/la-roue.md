# Fiche jeu — La Roue (fiche complète, L7)

> **Statut :** ✅ **fiche complète validée par le porteur du projet le 12/12/2026** (décisions R-1 à R-7 du § 10) · fiche courte validée le 6/12/2026 · **Lot :** L7 · **Prérequis :** doc 09 (socle, **§ 14 jeux instantanés**), 04 § 2 septies, 05 § 3 septies, 07, 11 § 2 septies, 13 § V4 sexies.

| | |
|---|---|
| Slug (URL `/jeux/la-roue`) | `la-roue` |
| Nom affiché (modifiable en base) | La Roue |
| `engine_type` | `wheel` |
| Mode | instantané (une requête, un résultat, une transaction : doc 09 § 14.3) |
| Statut à la fin de L7 | `coming_soon` ; passage à `live` sur accord explicite du porteur du projet (J-12) |

## 1. Principe (en français simple)

Le joueur mise et lance la roue : **50 segments**, chacun avec un multiplicateur (de ×0 à ×10). Le segment où la roue s'arrête est tiré par le serveur ; le joueur reçoit sa mise multipliée par ce multiplicateur. Un segment ×0,5 rend la moitié de la mise ; ×0 la perd.

## 2. Règle exacte

Entrées : graine serveur, graine client, nonce (doc 09 § 14.2). Aucun paramètre de pari.

```
i  = drawInt(50)                 // un seul tirage, bloc 0 ; 50 = nombre de segments de la config
m  = segments[i]                 // multiplicateur en centièmes (0 = perdu)
W  = ⌊ S × m / 100 ⌋             // m = 0 → LOST ; m > 0 → WON (payout > 0, même si m < 100)
```

**Table des segments** (ordre = ordre d'affichage sur la roue, sens horaire à partir du haut ; 50 positions, aucun segment voisin identique) :

| Multiplicateur | ×0 | ×0,5 | ×1 | ×1,5 | ×2 | ×3 | ×5 | ×10 |
|---|---|---|---|---|---|---|---|---|
| `m100` | 0 | 50 | 100 | 150 | 200 | 300 | 500 | 1 000 |
| Segments | 18 | 11 | 10 | 4 | 3 | 2 | 1 | 1 |
| Probabilité | 36 % | 22 % | 20 % | 8 % | 6 % | 4 % | 2 % | 2 % |

**RTP exact = Σ `m100` / (100 × 50) = 4 850 / 5 000 = 97,00 %.** Écart-type d'un pari ≈ 1,61 × la mise ; 42 % des lancers rendent au moins la mise ; 14 % rendent ≥ ×2.
Plus grand multiplicateur ×10 → **mise maximale effective = `min(500 000, ⌊5 000 000 × 100 / 1 000⌋)` = 500 000** (le paiement maximal est atteint exactement : 5 000 000).

## 3. Configuration (`games.config`, copiée dans chaque pari)

```json
{ "minBet": 250, "maxBet": 500000, "maxPayout": 5000000, "rtpBp": 9700,
  "segments": [1000,50,0,150,0,100,200,0,50,100,0,50,300,0,100,150,100,50,0,200,0,50,0,50,0,500,
               50,0,150,50,0,200,50,100,0,100,0,300,100,0,100,0,150,0,50,0,50,100,0,100] }
```
`segments` : 8 à 100 entiers, chacun dans `[0, 10 000]` (jusqu'à ×100), au moins un `0`. Le contrôle calcule `Σ segments / N` et exige `rtpBp − 50 ≤ RTP ≤ rtpBp`. Changer la table (nombre de segments, valeurs) est une modification de **configuration**, sans code : la mise maximale effective et l'affichage s'adaptent.

## 4. Paris (API : doc 05 § 3 septies)

`POST /api/games/la-roue/bets` · corps `{ "stake": 1000 }` · `Idempotency-Key`. Réponse (aucun solde) :

```jsonc
{ "id": "…", "status": "WON", "stake": 1000, "payout": 500, "m100": 50,
  "params": {}, "result": { "index": 8, "m100": 50 },
  "seed": { "index": 1, "commitment": "…", "clientSeed": "…", "nonce": 12 }, "createdAt": "…" }
```
`GET /api/games/la-roue/rules` publie la table des segments et la mise maximale effective ; le front **ne contient aucune valeur de la roue**.

## 5. Interface (doc 11 § 2 septies)

Surface sombre, mobile d'abord. Un écran : la **roue** (50 secteurs, étiquettes lisibles pour les multiplicateurs ≥ ×1,5, couleur **et** libellé par palier, jamais la couleur seule), champ **Mise** (raccourcis 250 · 1 000 · 5 000 · 25 000 · dernière mise), bouton « Lancer la roue · {mise} », panneau « Équité » replié, lien « Vérifier mes parties ». **« Table des gains »** textuelle (liste : multiplicateur, nombre de segments, probabilité — calculée par le serveur) pour les lecteurs d'écran et la transparence. États : prêt · rotation (**4 s**, décélération, arrêt sur le secteur annoncé par le serveur ; tours supplémentaires purement décoratifs ; bouton « Passer ») · résultat (« Segment ×{m} : +{gain net} FCFA » / « −{perte nette} FCFA » / « Mise rendue ») · erreur · jeu indisponible. `prefers-reduced-motion` : **aucune rotation**, le secteur gagnant est simplement mis en évidence. Solde relu **après** l'animation. Aucun son.

## 6. Critères d'acceptation (→ tests)

1. **Étant donné** les vecteurs de référence (doc 09 § 14.8-1), **alors** l'index et le multiplicateur de chaque nonce sont ceux du script Python (TypeScript Worker et navigateur).
2. **Étant donné** la table par défaut, **alors** 50 segments, Σ = 4 850, RTP exact 9 700 pb, aucun segment voisin identique, `drawInt(50)` exact aux bornes (`U = 0 → 0`, `U = limit − 1 → 49`, `U = limit` rejeté).
3. **Étant donné** un tirage sur un segment ×0,5 et une mise de 1 000, **alors** `WON`, `payout = 500`, `user_cash` −500 net ; sur ×0 → `LOST`, aucune écriture de gain ; sur ×10 avec 500 000 → `payout = 5 000 000`, accepté, I6b et I6c verts.
4. **Étant donné** une mise de 251 sur ×1,5, **alors** `W = 376` (⌊376,5⌋).
5. **Étant donné** un million de lancers simulés, **alors** RTP mesuré à ±4 σ de 97,00 % (σ ≈ 1,61/√N) et fréquence de chaque segment à ±4 σ de 1/50.
6. **Étant donné** une config dont le maximum est ×20, **alors** mise maximale effective 250 000 : un pari de 250 001 → `bet_out_of_range` ; **étant donné** une table de RTP 100 % (Σ = 5 000) ou de 96 % (Σ = 4 800), **alors** config refusée, jeu « indisponible » ; 96,5 % (Σ = 4 825) accepté.
7. **Étant donné** un corps avec un champ inconnu ou une mise non entière, **alors** `validation_failed` ; aucun effet, nonce inchangé.
8. Les critères communs du doc 09 § 14.8 (2 à 10) s'appliquent tels quels.
9. E2E : joueur approvisionné en SQL, jeu `live` le temps du test (puis remis à son statut d'origine), plusieurs lancers, secteur affiché = `result.index`, « Passer » et mouvement réduit testés, `/verifier` confirme après rotation, thèmes encre et indigo, aucune erreur console, table des gains accessible au clavier.

## 7. Cas limites

| Cas | Comportement |
|---|---|
| Segment ×0,5 ou ×1 | `WON` (payé) : l'historique affiche « −… FCFA » ou « Mise rendue », jamais « Gagné » trompeur ; le libellé vient du signe `payout − stake` |
| Table modifiée entre deux paris | chaque pari porte la table de **sa** config ; l'ancien pari reste vérifiable |
| Réponse perdue, double clic, solde insuffisant | comme Pile ou Face § 7 |

## 8. Hors périmètre (L7)

Choix de segments, plusieurs roues, jackpot cumulé, mode automatique (J-10), sons.

## 9. Constaté à l'implémentation

- Code partagé : `packages/shared/src/games/wheel.ts` (50 segments depuis `games.config`, Σ des multiplicateurs = 4 850 → RTP exact 97,00 %) ; le SVG de la roue et la **table des gains textuelle** sont générés à partir de `GET /api/games/:slug/rules` (aucune règle dans le front) ; animation 4 s, « Passer ».
- Test : `games.instant.test.ts`, vecteurs Python indépendants, simulation 1 M de tirages, E2E `zz-jeux-instantanes.spec.ts`. Le jeu reste `coming_soon` (J-12).

## 10. Décisions à valider (propres à La Roue)

| N° | Proposition | Statut |
|---|---|---|
| R-1 | **50 segments**, table du § 2 (×0 ×18 · ×0,5 ×11 · ×1 ×10 · ×1,5 ×4 · ×2 ×3 · ×3 ×2 · ×5 ×1 · ×10 ×1) → RTP exact **97,00 %**. | ✅ |
| R-2 | **Multiplicateur maximal ×10** (jackpot) : mise maximale effective 500 000 = paiement maximal 5 000 000. | ✅ |
| R-3 | **36 % de segments ×0**, 42 % rendant au moins la mise (jeu à faible variance, adapté à des mises de 250 à 5 000). | ✅ |
| R-4 | **Mise 250 à 500 000 XOF** (G-1). | ✅ |
| R-5 | Table **en configuration** (`games.config.segments`), modifiable sans code, contrôlée à chaque lecture. | ✅ |
| R-6 | Animation de **4 s**, « Passer », **mouvement réduit = aucune rotation**, solde relu **après** l'animation ; aucun son. | ✅ |
| R-7 | **« Table des gains »** textuelle toujours visible (probabilités affichées). | ✅ |

## 11. Interdits

- Ne jamais calculer ni deviner le segment côté client ; ne jamais coder en dur la table, le nombre de segments, un multiplicateur ou le nom du jeu.
- Ne jamais faire tourner la roue avant d'avoir reçu la réponse du serveur ; l'angle d'arrêt dérive de `result.index`, jamais d'un tirage du client.
- Ne jamais présenter un `WON` inférieur à la mise comme un gain.
- Ne jamais régler hors `settleBet` ni écrire dans `ledger_*` hors `postEntry()`.
