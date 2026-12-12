# 09 — Socle des jeux

> **Statut :** ✅ **§§ 1 à 13 validés par le porteur du projet le 8/12/2026** (décisions G-1 à G-10 du § 12, sans modification) · ✅ **§ 14 (jeux instantanés, L7) validé le 12/12/2026** (décisions J-1 à J-12) · **Lot :** L6 (Envol) puis L7 · **Prérequis :** docs 01 (DF-05, DF-06, DF-17, DF-30, DF-33), 04 § 2 sexies, 05 § 3 sexies, 07 (§ 3 : `bet_stake`, `bet_win`, `bet_refund`), 10/envol, 13 § V4 quinquies.
> **Principe :** le serveur est la seule autorité. Un résultat dérive d'une **graine serveur engagée avant les mises** (son hash est publié d'avance, la graine est révélée après) : n'importe qui peut recalculer la manche. L'argent ne bouge que par `postEntry()` (doc 07), dans la **même transaction** que le changement d'état du pari.
> **Portée :** ce doc fixe ce qui est **commun aux 5 jeux** (RNG, plafonds, cycle de vie d'un pari, règlement, vérification, tests). Les règles propres à chaque jeu sont dans `10-jeux/<slug>.md` (Envol : complète ; les 4 autres : avant L7).

## 1. Vocabulaire

- **Pari** (`bets`) : une mise d'un joueur sur un jeu. **Manche** (`game_rounds`) : une partie collective (Envol : tous les joueurs de la salle jouent la même manche). Un jeu instantané (L7) n'a pas de manche : `bets.round_id` est `NULL`.
- **Mise** `S`, **paiement** `W` : entiers XOF (DF-06). `W` est le **paiement total** (mise incluse, doc 07 § 3). Une mise perdue n'a aucune écriture de plus que `bet_stake`.
- **Multiplicateur** : entier en **centièmes** (`m100` : `250` = ×2,50). Aucun flottant dans le calcul d'un résultat ni d'un paiement.
- **Graine serveur** `serverSeed` : 32 octets aléatoires (`crypto.getRandomValues`), notée en hexadécimal (64 caractères). **Engagement** `commitment` = hex(SHA-256 des 32 octets de la graine).

## 2. RNG vérifiable (algorithme exact)

Tout est implémenté **une seule fois** dans `packages/shared/src/games/rng.ts` (utilisé par le Worker, les tests **et** la page de vérification du navigateur).

1. **Engagement** : `commitment = hex(SHA256(serverSeedBytes))`. Publié à l'ouverture de la manche (avant la première mise), stocké en base ; la graine reste secrète (stockage du Durable Object, jamais en base ni dans un log avant la fin de la manche).
2. **Bloc pseudo-aléatoire** : `block(serverSeed, context, nonce, cursor) = HMAC-SHA256(clé = serverSeedBytes, message = UTF-8("vinbet:v1:" + context + ":" + nonce + ":" + cursor))` (32 octets). `nonce` : numéro de la manche (entier ≥ 1, séquence par jeu) ; `cursor` : index du bloc (0 pour le premier). `context` : `"crash"` pour Envol ; pour un jeu instantané (L7), la **graine client** du joueur (doc de chaque fiche).
3. **Uniforme 53 bits** : `U` = entier formé par les 7 premiers octets du bloc (big-endian, 56 bits) décalé de 3 bits à droite → `U ∈ [0, 2⁵³)`. Un flottant `U / 2⁵³` n'est jamais utilisé pour décider (il ne sert qu'à l'affichage de la page de vérification).
4. Les calculs se font en `BigInt` (pas de dépassement, mêmes résultats partout). Un jeu qui a besoin de plusieurs tirages incrémente `cursor` (jamais de réutilisation d'un bloc).
5. **Vecteurs de test partagés** (fichier `packages/shared/test-vectors/games.json`, rejoués par les tests TypeScript et par la page de vérification) : graine `00112233…eeff` répétée (`00112233445566778899aabbccddeeff` ×2) → `commitment = 4773d12e2371bb935b9a0f5439b4a1c3ad3f2414b86980f8418d1cfabdfadfef` ; manches 1 à 5 d'Envol (RTP 97 %, plafond ×1 000) → `U = 2462076172831134, 4152817649566905, 3557605864906628, 7558856474786068, 3519580038234224` et `m100 = 133, 179, 160, 603, 159`.

**Ce que cet engagement prouve, et ne prouve pas** (à lire par le porteur du projet) : il prouve que la graine d'une manche n'a pas été **choisie après** avoir vu les mises (le hash est publié avant), et que le résultat se recalcule de la graine révélée. Il ne prouve pas que l'exploitant n'a pas **choisi** la graine à l'avance : c'est borné par la mesure statistique du RTP (§ 9) et par la publication des manches. Pas de graine client dans une manche collective (aucun joueur ne peut en imposer une aux autres) ; les jeux instantanés ont une graine client par joueur (doc de la fiche, L7). Variante renforcée possible plus tard : chaîne de hachage publiée (décision G-3).

## 3. Configuration (`games.config`) — l'avantage maison n'est pas dans le code

Colonne `games.config jsonb` (doc 04 § 2 sexies), validée par un schéma Valibot **par `engine_type`** à chaque lecture (config invalide → le jeu passe en « indisponible », jamais de valeur par défaut silencieuse). Socle commun :

| Clé | Envol (valeur proposée) | Sens |
|---|---|---|
| `minBet` | `250` | mise minimale (XOF) |
| `maxBet` | `500 000` | mise maximale (XOF) |
| `maxPayout` | `5 000 000` | **paiement maximal par pari** (XOF) ; au-delà, le paiement est plafonné (G-2) |
| `rtpBp` | `9700` | RTP théorique en points de base (97 %) |

Le moteur ajoute ses propres clés (Envol : § 10/envol). Une modification de `games.config` s'applique à la **manche suivante** (la manche en cours garde son instantané, `game_rounds.config` ; un pari porte la config de sa manche). Valeurs entières uniquement ; `minBet ≤ maxBet`, `maxPayout ≥ maxBet`, `5 000 ≤ rtpBp ≤ 9 990`.

## 4. Interface d'un moteur

```ts
// apps/api/src/games/engine.ts
interface BetRules { minBet: Xof; maxBet: Xof; maxPayout: Xof; rtpBp: number }
interface GameEngine<Config, Params, Outcome> {
  readonly engineType: string;
  parseConfig(raw: unknown): Config & BetRules;          // Valibot ; lève si invalide
  validateBet(config: Config, stake: Xof, params: unknown): Params; // bornes, paramètres du jeu (ex. encaissement auto)
  resolve(config: Config, seed: SeedContext): Outcome;   // PUR et déterministe : même graine → même résultat
  payout(config: Config, stake: Xof, params: Params, outcome: Outcome, action?: PlayerAction): Xof | 0; // entier, ≤ maxPayout
}
```

- `resolve` et `payout` sont **purs** (aucun accès réseau, base ou horloge) : testables par simulation (§ 9) et rejouables par la page de vérification.
- Deux familles : **temps réel** (Envol : manche collective portée par un Durable Object, doc 10/envol) et **instantané** (L7 : une route `POST /api/games/<slug>/bets` qui engage, tire et règle dans une transaction ; Chasse au trésor : plusieurs étapes, un pari « ouvert » entre deux actions). Les routes instantanées et leur graine client sont spécifiées dans les fiches de L7 ; le socle n'en fige que les règles de ce document.
- Le front ne contient **aucune règle** : il affiche ce que le serveur annonce (DF-05).

## 5. Cycle de vie d'un pari

États de `bets.status` : `PLACED` → `WON` | `LOST` | `REFUNDED` (terminaux, un trigger `bets_guard` interdit toute autre transition et toute modification des colonnes immuables ; ni `DELETE` ni `TRUNCATE`).

| Transition | Déclencheur | Effets (même transaction) |
|---|---|---|
| (création) → `PLACED` | pari valide pendant la phase de mises | ligne `bets` insérée ; `postEntry(betStakeEntry)` (`user_cash −S`, `house +S`, clé `bet:<id>:stake`) ; un solde insuffisant fait échouer **toute** la transaction (`insufficient_funds`, rien n'est créé) |
| `PLACED` → `WON` | encaissement valide (manuel ou automatique) | `UPDATE bets … WHERE status = 'PLACED'` (`payout`, `cashed_m100`, `settled_at`) ; `postEntry(betWinEntry)` (`house −W`, `user_cash +W`, clé `bet:<id>:win`) |
| `PLACED` → `LOST` | manche terminée sans encaissement | `UPDATE … WHERE status = 'PLACED'` ; **aucune écriture** |
| `PLACED` → `REFUNDED` | manche annulée (§ 8) | `postEntry(betRefundEntry)` (`house −S`, `user_cash +S`, clé `bet:<id>:refund`) |

Règles :
- **Idempotence** : l'`UPDATE … WHERE status = 'PLACED'` est la garde ; le règlement rejoué ne fait rien (compte de lignes = 0 → aucune écriture). Les clés d'idempotence du grand livre sont la seconde ceinture ; l'invariant I6b (doc 07) contrôle après coup : une seule mise, au plus un gain **ou** un remboursement.
- **Placement atomique** : vérification de la session (`sessions` valide, utilisateur `ACTIVE`) **dans** la transaction de placement ; la mise est débitée **avant** que le pari soit accepté ; le joueur n'est informé « pari accepté » qu'après le `COMMIT`.
- **Un seul pari par joueur et par manche** (index unique partiel, G-6).
- **Aucun appel réseau dans une transaction SQL** (règle commune).
- **Un règlement ne dépend jamais du client** : l'instant d'un encaissement manuel est celui de la **réception par le serveur** (horloge du Durable Object), jamais un horodatage client.
- Le paiement `W = min(⌊S × m100 / 100⌋, maxPayout)`, calcul entier ; si le plafond est atteint avant la fin de la manche, l'encaissement est **déclenché automatiquement** à ce multiplicateur (doc 10/envol § 5) : le RTP ne change pas.

## 6. Plafonds et protection de la banque

- Mise `minBet`–`maxBet`, paiement `maxPayout` par pari (§ 3). Chaque pari est refusé hors bornes (`bet_out_of_range`).
- **Pas de plafond d'exposition par manche au MVP** (G-7) ; une alerte (`bet.large_win`) est journalisée pour tout paiement ≥ 1 000 000 XOF, et `round.exposure` journalise à chaque fin de manche le total des mises et des paiements (surveillance, pas de blocage).
- Interrupteur : `games.status = 'maintenance'` ou `hidden` → plus aucune **nouvelle manche** ni nouveau pari ; la manche en cours se termine normalement (aucun pari n'est jamais abandonné).
- Limites de rythme : § 10/envol (socket) ; `GAME_LIMITER` (30 ouvertures de WebSocket / 60 s / IP).

## 7. Règlement par le grand livre

- Opérations déjà livrées en L3 (`operations.ts` : `betStakeEntry`, `betWinEntry`, `betRefundEntry`) ; **aucune nouvelle écriture** de grand livre en L6. `postEntry` reste la seule porte d'écriture.
- Chaque règlement est une fonction `settleBet(sql, betId, decision)` unique (module `games/settle.ts`), appelée par le Durable Object **et** par le cron de rattrapage (§ 8) : même transaction, même garde.
- Le solde affiché est toujours **relu** (`GET /api/wallet`) après un règlement ; le message temps réel ne porte jamais de solde.

## 8. Défaillances et rattrapage

| Situation | Règle |
|---|---|
| Écriture en base impossible au moment d'un encaissement | le Durable Object **ne confirme pas** au joueur ; il réessaie (alarme, 5 s, jusqu'à la fin de la manche + 60 s) avec la **même décision** ; un encaissement non confirmé n'est jamais « perdu » : si la manche a pris fin, le résultat est tranché par la règle suivante |
| Manche terminée, paris encore `PLACED` (coupure du Durable Object, panne de base) | cron `*/5` : pour une manche `ENDED` dont le résultat (`result_m100`) est en base, tout pari `PLACED` est réglé **de façon déterministe** : encaissement automatique atteint (`auto_cashout_m100 ≤ result_m100`) → `WON` à ce multiplicateur ; sinon → `LOST`. Un encaissement manuel n'est confirmé qu'après son écriture en base : il n'existe donc pas hors base |
| Manche bloquée (aucune fin enregistrée depuis 10 min) | cron : manche `CANCELLED`, tous ses paris `PLACED` → `REFUNDED` ; alerte `round.stalled` |
| Redéploiement ou éviction du Durable Object | l'état (phase, graine, instants, paris) est dans le stockage du Durable Object ; au réveil il recalcule la phase à partir des **horodatages stockés** (jamais d'un compteur en mémoire) ; une manche dont le moment de fin est passé est terminée immédiatement |

## 9. Tests statistiques et critères

- **Distribution exacte** : pour des seuils `k`, la fonction de résultat vérifie `P(m100 ≥ k) = rtpBp / (100·k)` aux **bornes entières** (test sur les valeurs limites de `U`, sans échantillonnage).
- **Simulation d'1 000 000 de manches** (PRNG rapide à graine fixe `PROPERTY_SEED`, transformation `U → m100` réelle) : pour les stratégies « encaisser à ×1,5, ×2, ×5, ×10, ×100 », le RTP mesuré est dans **±4 écarts-types** du RTP théorique (écart-type calculé par le test : `x·√(p(1−p)/N)`, `p = rtp/x`) ; reproductible (la graine est affichée en cas d'échec).
- **Chaîne complète** (HMAC réel) sur 20 000 manches : RTP dans la tolérance, aucune sortie hors `[100, plafond]`, tous les résultats rejouables depuis la graine révélée.
- Tests d'API et de Durable Object (en mémoire, horloge injectable) : § 10/envol § 11.

## 10. Vérifier une partie (équité publique)

- Route publique `GET /api/games/envol/rounds/:id` (manche **terminée** seulement : sinon `404`) : `{ id, nonce, commitment, serverSeed, resultM100, rtpBp, capM100, endedAt }` — aucune donnée de joueur. `GET /api/games/envol/rounds?limit=20` : dernières manches terminées.
- Écran `/verifier` (doc 11 § 2 sexies) : le joueur saisit (ou ouvre depuis une manche) la graine révélée ; le **navigateur** recalcule l'engagement et le résultat avec **le même code** (`packages/shared`, WebCrypto) et affiche « Engagement conforme / Résultat conforme » ou la différence. Aucune confiance dans le serveur pour cette page : le calcul est local.
- La graine d'une manche n'est révélée qu'à la fin de **cette** manche (jamais avant) ; l'engagement de la manche suivante est publié à son ouverture.

## 11. Critères d'acceptation (→ tests)

1. **Étant donné** les vecteurs du § 2, **alors** TypeScript (Worker, navigateur) et la page de vérification produisent exactement `commitment`, `U` et `m100` attendus.
2. **Étant donné** un solde de 1 000 et une mise de 1 000, **quand** le pari est placé, **alors** `user_cash = 0`, `house` +1 000, une seule `bet_stake` ; une mise de 1 001 → `422 insufficient_funds`, aucun pari, aucune écriture.
3. **Étant donné** N paris simultanés d'un même joueur sur un solde insuffisant pour tous, **alors** aucun solde négatif et au plus un pari par manche.
4. **Étant donné** un pari `PLACED`, **quand** deux règlements concurrents (encaissement + cron) s'exécutent, **alors** une seule écriture `bet_win` ; un pari `WON` ne repasse jamais `LOST`.
5. **Étant donné** une manche annulée, **alors** chaque pari est `REFUNDED` une fois, `user_cash` restitué, `check:invariants` I6b vert.
6. **Étant donné** une mise hors bornes, un pari en dehors de la phase de mises, ou un joueur non `ACTIVE`, **alors** refus sans effet.
7. **Étant donné** `games.config` invalide ou `status = 'maintenance'`, **alors** aucune nouvelle manche ; la manche en cours se termine et se règle.
8. **Étant donné** la simulation du § 9, **alors** le RTP mesuré est dans la tolérance.
9. **Étant donné** la page de vérification et une manche terminée, **alors** engagement et résultat sont confirmés ; une graine modifiée d'un caractère → « non conforme ».
10. Aucune graine, aucun `serverSeed` avant la fin de la manche dans une réponse, un log, un message WebSocket ou le stockage du navigateur ; aucun numéro en clair dans les logs de jeu.

## 12. Décisions à valider

| N° | Proposition | Statut |
|---|---|---|
| G-1 | **Mise 250 à 500 000 XOF pour les 5 jeux** (valeurs fournies le 7/12/2026), en configuration par jeu (`games.config`) : une fiche de L7 peut les resserrer. | ✅ validée le 8/12/2026 |
| G-2 | **Paiement maximal par pari : 5 000 000 XOF** (= 10 × la mise maximale), plafonné **sans changer le RTP** (encaissement automatique au multiplicateur qui atteint le plafond). Valeur à confirmer par le porteur du projet. | ✅ validée le 8/12/2026 |
| G-3 | **Engagement par manche** (hash publié avant les mises, graine révélée après), sans graine client en manche collective ; la **chaîne de hachage** publiée est une évolution possible, pas un prérequis. | ✅ validée le 8/12/2026 |
| G-4 | RTP en **configuration** (`rtpBp`), 97 % pour Envol (valeur fournie). | ✅ validée le 8/12/2026 |
| G-5 | Résultats et paiements en **entiers** (`m100`, `BigInt`) ; aucun flottant ne décide d'un résultat ni d'un paiement. | ✅ validée le 8/12/2026 |
| G-6 | **Un seul pari par joueur et par manche** (pas de double pari en MVP). | ✅ validée le 8/12/2026 |
| G-7 | **Pas de plafond d'exposition par manche** au MVP : surveillance (`round.exposure`, `bet.large_win`) seulement. | ✅ validée le 8/12/2026 |
| G-8 | Un encaissement n'est **confirmé au joueur qu'après son écriture en base** ; la décision tranche à l'instant de réception serveur (jamais d'horodatage client). | ✅ validée le 8/12/2026 |
| G-9 | Règlement rattrapé par cron de façon **déterministe** (§ 8) ; manche bloquée > 10 min → annulée et remboursée. | ✅ validée le 8/12/2026 |
| G-10 | Page publique « Vérifier une partie » (`/verifier`) calculée **dans le navigateur** avec le code partagé. | ✅ validée le 8/12/2026 |

## 12 bis. Constaté à l'implémentation (L6)

- Code partagé : `packages/shared/src/games/{rng,crash,config,protocol}.ts` (vecteurs dans `packages/shared/test-vectors/games.json`) ; API : `apps/api/src/games/` (`rounds`, `settle`, `place-bet`, `crash-room-core`, `crash-room`, `routes`) et `jobs/games.ts` ; la configuration d'un jeu est relue et validée à chaque ouverture de manche (`parseCrashConfig`) puis **copiée** dans la manche (`game_rounds.config`).
- Invariant **I6b** ajouté à `check:invariants` : une seule mise par pari, au plus un gain ou un remboursement.
- Les tests qui modifient `games` (`catalog.test.ts`, `catalogue.spec.ts`) restaurent les lignes par `UPDATE` (jamais `DELETE`) : les manches référencent `games(id)`.

## 13. Interdits

- Ne jamais calculer, deviner ni accepter un résultat, un multiplicateur ou un horodatage venant du client.
- Ne jamais écrire dans `ledger_*` hors `postEntry()` ; ne jamais régler un pari sans la garde `WHERE status = 'PLACED'`.
- Ne jamais révéler une graine avant la fin de sa manche, ni la journaliser, ni la stocker côté client.
- Ne jamais coder en dur une mise, un RTP, un plafond ou un nom de jeu (`games.config` et `games` sont la source).
- Ne jamais réutiliser un `cursor` ni un `nonce` pour une graine.
- Ne jamais appeler le réseau dans une transaction SQL.

## 14. Jeux instantanés (compléments L7) — ✅ validé le 12/12/2026

> **Portée :** `coinflip`, `dice`, `wheel` (un pari = un résultat immédiat) et `mines` (plusieurs étapes). Précise le § 2 (« pour un jeu instantané, `context` = la graine client ») et les §§ 4, 5, 9 et 10. Règles propres à chaque jeu : [`10-jeux/<slug>.md`](10-jeux/00-index.md). Tout ce qui n'est pas dit ici suit les §§ 1 à 13.

### 14.1 Paire de graines d'un joueur (pas de manche)
- Un joueur a **une paire active** (table `game_seeds`, doc 04 § 2 septies) : `serverSeed` secrète, `commitment` = SHA-256 (affiché dans le jeu **avant** tout pari), `clientSeed` (16 caractères hexadécimaux tirés à la création, modifiable : `^[A-Za-z0-9_-]{1,32}$`), `nextNonce` (≥ 1). La paire est créée au premier pari ou au premier `GET /api/seeds/current`.
- `serverSeed(userId, index)` = hex(HMAC-SHA256(clé = secret `GAME_SEED_KEY`, message = UTF-8 `"vinbet:v1:seed:<userId>:<index>"`)) : **dérivée, jamais écrite en base** avant sa révélation (une sauvegarde ou une lecture de la base ne permet de prédire aucun résultat). `index` ≥ 1, séquence par joueur ; `key_version` (colonne) prépare une rotation de la clé maître : une ancienne version reste en service tant qu'une graine qui en dérive n'est pas révélée.
- **Révélation par rotation** : `POST /api/seeds/rotate` passe la paire active à `REVEALED` (la graine est alors lisible et stockée), en ouvre une nouvelle (`index + 1`, graine client reprise ou fournie, nonce 1). Refusée (`seed_in_use`) tant qu'un pari multi-étapes est ouvert. Aucune rotation automatique : le joueur décide (la page `/verifier` l'explique).
- **Le nonce ne se réinitialise jamais** dans une paire, même si la graine client change : le couple (graine serveur, nonce) ne sert qu'**une fois** (sinon un joueur pourrait rejouer des résultats déjà vus). Unicité garantie par la base (`UNIQUE (seed_id, seed_nonce)`).

### 14.2 Tirage (code partagé `packages/shared/src/games/draw.ts`)
- `context = "<engine_type>:<clientSeed>"` (ex. `coinflip:3fa9…`), `nonce` = nonce du pari, `cursor` = n° du bloc consommé dans ce pari (0, 1, 2…) ; le bloc est celui du § 2, inchangé.
- `drawInt(n)` (entier uniforme de `[0, n)`, 2 ≤ n ≤ 2³²) : `limit = 2⁵³ − (2⁵³ mod n)` ; lire `U` du bloc suivant ; si `U ≥ limit` (probabilité < 2⁻²⁰) le rejeter et lire le bloc suivant, sinon renvoyer `U mod n`. **Aucun biais, aucun flottant.**
- Les blocs sont précalculés en lot (par moteur : 4, 8, 4 et 40) ; épuisement (jamais en pratique) → le pari échoue **sans effet** (500, rien d'écrit).
- `resolve(config, params, draw)` est **pure et synchrone** (elle consomme `draw`) : le même code sert le Worker, les simulations (un PRNG rapide est injecté à la place de `draw`) et la page de vérification. Les vecteurs de test sont produits par un **script de référence indépendant** (Python, `hmac`/`hashlib`) et rejoués par TypeScript (`packages/shared/test-vectors/games.json`) : deux implémentations, mêmes résultats.

### 14.3 Pari instantané : une seule transaction
`POST /api/games/:slug/bets` (en-tête `Idempotency-Key` = UUID choisi par le client = `client_ref`) :

1. session valide et joueur `ACTIVE` (relus dans la transaction) ;
2. rejeu par `(user, client_ref)` → **le même résultat** (`idempotency_conflict` si mise ou paramètres diffèrent) ;
3. jeu `live` ; `games.config` lue **dans** la transaction et validée (§ 14.4) ; bornes de mise (effective) et paramètres du jeu ;
4. paire active verrouillée `FOR UPDATE` (créée si absente) : **les paris d'un même joueur sont sérialisés** ; `nonce = next_nonce`, puis `next_nonce + 1` ;
5. graine dérivée, résultat calculé, paiement `W = ⌊S × m100 / 100⌋` ;
6. `postEntry(betStakeEntry)` (`insufficient_funds` annule tout, **nonce compris**), `INSERT bets` (`PLACED`, config, graine client, nonce, paramètres, résultat) ;
7. règlement par le **même `settleBet`** (variante transactionnelle `settleBetIn(tx, …)`) : `WON` (`bet_win` de `W`) ou `LOST` (aucune écriture) ;
8. `COMMIT`, puis réponse. **Le résultat n'est jamais connu du client avant le `COMMIT`.**

Précisions : `WON` signifie « **payé** » (`payout > 0`), **même si `W < S`** (ex. ×0,50) ; `cashed_m100` = multiplicateur appliqué ; une mise rendue (égalité) = `WON` à ×1,00. Aucun appel réseau dans la transaction (le HMAC est local). Aucun pari instantané ne reste `PLACED` après la réponse (sauf `mines`, § 14.5).

### 14.4 Configuration, RTP exact et plafond de paiement
- Mêmes clés que le § 3 (`minBet`, `maxBet`, `maxPayout`, `rtpBp`) + clés du moteur (fiches). `parseConfig` **calcule le RTP théorique exact** (rationnel, entiers) et refuse la configuration si `RTP exact > rtpBp` (une faute de frappe ne doit jamais désavantager la banque) ou `< rtpBp − tolérance` (50 pb ; 100 pb pour `mines`). Config invalide → jeu « indisponible » (§ 3).
- **Mise maximale effective** = `min(maxBet, ⌊maxPayout × 100 / m100max⌋)`, `m100max` = plus grand multiplicateur atteignable **en un pari** (`mines` : au premier pas). Un pari au-dessus est refusé (`bet_out_of_range`) : **on ne tronque jamais un paiement**, donc le RTP reste exact. La valeur est publiée par `GET /api/games/:slug/rules`.
- Le pari garde un **instantané** de la config (`bets.config`) : une modification de `games.config` s'applique au pari **suivant**, et un ancien pari reste vérifiable.

### 14.5 Pari en plusieurs étapes (`mines`)
- Le pari reste `PLACED` entre deux actions. **Un seul pari ouvert par joueur et par jeu** (`bet_in_progress`, index unique partiel). Chaque action verrouille le pari (`FOR UPDATE … WHERE status = 'PLACED'`), recalcule le résultat depuis la graine ; **rien du résultat n'est stocké ni renvoyé tant que le pari est ouvert** (seulement les cases déjà révélées, `bets.result`).
- Un pari sans action depuis `openTtlMs` est réglé par le cron `*/5` (`runGameJobs`) : voir la fiche. Une maintenance (`games.status ≠ live`) n'interrompt pas un pari ouvert (§ 6).
- Le plafond `maxPayout` arrête le jeu **avant** le pas qui le dépasserait (encaissement automatique au palier atteint) : arrêt légitime, RTP intact.

### 14.6 Vérification
Après rotation, `/verifier` (onglet « Mes parties ») recalcule **dans le navigateur** l'engagement puis, pour chaque pari de la paire, le résultat à partir de (graine serveur, graine client, nonce, jeu, paramètres, config du pari). Avant rotation, seul l'engagement est vérifiable (affiché dans le jeu). **Ce que ça prouve** : la graine serveur était fixée avant le pari et ne dépend ni de la mise ni du choix du joueur ; la graine client (choisie par le joueur) empêche la banque de précalculer une suite de résultats connue du joueur. **Ce que ça ne prouve pas** : que l'exploitant n'a pas choisi la clé maître à dessein ; borné par la mesure statistique du RTP (§ 9) et par la vérification de chaque pari après rotation.

### 14.7 Rythme, abus et jeu responsable
`BET_LIMITER` (par IP, 120 req/60 s, namespace `1008`) en plus de la sérialisation par paire ; **aucun pari automatique ni en série** (aucune route « N paris », aucun mode auto) ; historique personnel `GET /api/games/:slug/bets` (`no-store`) ; les limites de jeu du joueur relèvent du doc 15 (L8).

### 14.8 Critères d'acceptation communs (→ tests)
1. **Étant donné** les vecteurs du script de référence (graine, graine client, nonce), **alors** `commitment`, blocs, `drawInt` et résultats de chaque jeu sont identiques en TypeScript (Worker, navigateur) et en Python.
2. **Étant donné** `n` quelconque et un `U` choisi aux bornes (`limit − 1`, `limit`, `2⁵³ − 1`), **alors** `drawInt(n)` est exact (valeur, rejet, bloc suivant) ; la distribution exacte de chaque jeu (énumération, rationnels) vaut la distribution annoncée.
3. **Étant donné** un solde de 1 000 et une mise de 1 000, **alors** pari accepté, solde = `1 000 − 1 000 + W` ; une mise de 1 001 → `422 insufficient_funds`, aucun pari, aucune écriture, **`next_nonce` inchangé**.
4. **Étant donné** la même `Idempotency-Key` rejouée ×5, **alors** un seul pari, un seul débit, même réponse ; autre mise ou autres paramètres avec la même clé → `409 idempotency_conflict`.
5. **Étant donné** 20 paris simultanés d'un joueur (clés distinctes) sur un solde de 5 mises, **alors** aucun solde négatif, nonces distincts **sans trou**, `check:invariants` vert.
6. **Étant donné** une mise < 250, > mise maximale effective, non entière, ou un paramètre invalide, **alors** `bet_out_of_range` / `validation_failed`, aucune écriture, nonce inchangé.
7. **Étant donné** un jeu non `live`, un joueur non `ACTIVE`, une config invalide ou un `Origin` étranger, **alors** refus sans effet.
8. **Étant donné** la simulation d'un million de paris par jeu, **alors** le RTP mesuré est à ±4 écarts-types du RTP exact (calculé par le test).
9. **Étant donné** une paire active, **alors** aucune réponse, aucun log ni aucune ligne de base (hors `game_seeds` révélées) ne contient sa graine serveur ; `POST /api/seeds/rotate` la révèle une fois, et `/verifier` confirme engagement et résultats ; une graine modifiée d'un caractère → « non conforme ».
10. **Étant donné** une rotation pendant un pari `mines` ouvert, **alors** `409 seed_in_use` ; **étant donné** un second pari ouvert, **alors** `409 bet_in_progress`.
11. **Étant donné** un pari `WON`, **alors** `payout = ⌊stake × cashed_m100 / 100⌋` (invariant **I6c**, instantanés seulement) et I6b reste vert.

### 14.9 Décisions à valider (communes)
| N° | Proposition | Statut |
|---|---|---|
| J-1 | **Paire de graines par joueur** (engagement + graine client + nonce) pour les jeux instantanés ; pas de manche. | ✅ |
| J-2 | **Graine serveur dérivée** d'une clé maître (`GAME_SEED_KEY`, secret du Worker), jamais en base avant révélation. Nouveau secret à créer au déploiement : `<a-completer>`. | ✅ |
| J-3 | **Révélation par rotation** à la demande du joueur, jamais automatique ; refusée pendant un pari `mines` ouvert. | ✅ |
| J-4 | **Nonce jamais réinitialisé** ; graine client modifiable à tout moment. | ✅ |
| J-5 | **Résultat, règlement et écritures dans une transaction** ; réponse après `COMMIT` seulement. | ✅ |
| J-6 | **Mise maximale effective** (au lieu de tronquer un paiement) : le RTP reste exact. | ✅ |
| J-7 | **Tirage entier par rejet** (`drawInt`), contexte `<engine_type>:<graine client>` (précise le § 2). | ✅ |
| J-8 | **RTP exact calculé et contrôlé** à chaque lecture de la config (tolérance 50 pb, 100 pb pour `mines`). | ✅ |
| J-9 | **Mise 250 à 500 000 XOF** et **paiement maximal 5 000 000 XOF** pour les 4 jeux (G-1, G-2) ; **RTP visé 97 %** pour tous (valeur fournie pour Envol seulement : à confirmer pour les 4 autres). | ✅ |
| J-10 | **Aucun pari automatique ni en série** au MVP. | ✅ |
| J-11 | **Un pari instantané à la fois** par joueur (verrou de la paire) ; une seule partie `mines` ouverte à la fois. | ✅ |
| J-12 | Les 4 jeux **restent `coming_soon`** à la fin de L7 ; passage à `live` **jeu par jeu, sur accord explicite** (comme E-10), après recette. | ✅ |

### 14.10 Interdits
- Ne jamais écrire une graine serveur en base, dans un log ou dans une réponse avant sa rotation ; ne jamais réutiliser un couple (graine serveur, nonce).
- Ne jamais tronquer un paiement pour respecter `maxPayout` (refuser la mise) ; ne jamais coder en dur une mise, un RTP, une table de gains ou un nom de jeu.
- Ne jamais renvoyer au client l'emplacement des pièges, ni aucun résultat futur, tant qu'un pari est ouvert.
- Ne jamais régler un pari sans `settleBet`, ni écrire dans `ledger_*` hors `postEntry()`.
- Ne jamais ajouter de mode « pari automatique » ou de série de paris sans validation du porteur du projet.

### 14.11 Constaté à l'implémentation (L7)

- **Code** : partagé `packages/shared/src/games/{draw,instant-config,coinflip,dice,wheel,mines,verify-instant}.ts` (vecteurs produits par un script Python indépendant, `test-vectors/`) ; API `apps/api/src/games/{seeds,instant,instant-routes}.ts` (`settle.ts` expose `settleBetIn(tx, …)` : le pari instantané se règle dans la **même transaction** que la mise) ; migration `20261211100000_games_instant.sql` (up / rollback / up testé).
- **Écarts avec la version soumise** : (1) colonne ajoutée `game_seeds.rotation_key` (uuid, unique par joueur) qui rend la rotation de graine **idempotente** (rejeu d'un même appel = même révélation, pas de seconde rotation) ; (2) `touched_at` est mis à jour par `GREATEST(touched_at, now())` (un trigger interdit de le reculer) ; (3) la mise minimale est **relevée** si un gain positif arrondirait à 0 ; (4) une case hors grille renvoie `400 validation_failed` (et non 422) ; (5) codes d'erreur ajoutés : `bet_not_found` (404), `bet_closed`, `bet_in_progress`, `cashout_unavailable`, `seed_in_use` (409).
- **Rythme** : limiteur `BET_LIMITER` (120 requêtes/min par IP, `wrangler.jsonc`, namespace 1008) ; lectures sous `READ_LIMITER` (120/min par IP) — derrière un réseau mobile partagé (même IP), ce plafond peut être atteint : à surveiller en I-07 (log `rate_limited`) avant d'ouvrir un jeu. **Point ouvert (hérité de L1, non modifié en L7)** : `session.load()` traite toute erreur de `GET /api/me`, y compris un `429`, comme une session absente et renvoie vers `/connexion` ; une page de jeu fait ~7 lectures, donc un quota épuisé peut déconnecter visuellement le joueur. À arbitrer avec le porteur du projet avant d'ouvrir un jeu (relever `READ_LIMITER` ou ne vider la session que sur `401`).
- **Journaux** : `bet.large_win` (≥ 1 000 000), `bet.expired`, `seed.rotated`, `game.config_invalid`, `seed.key_missing` — jamais de graine ni de graine client dans un log.
- **Vérification** : `/verifier` → « Mes parties » (session requise) recalcule engagement, résultat et paiement dans le navigateur avec `verifyInstantBet` ; « Graine non révélée » tant que la paire est active.
- **Tests** : API 497 tests (dont `games.instant`, `games.mines`, `games.instant.concurrency`, `games-instant.migration`) ; invariant I6c ; web 163 tests ; E2E `zz-jeux-instantanes.spec.ts` (4 jeux, rotation, vérification, thèmes encre et indigo, aucune erreur console). Un test `deposits.settle` (`setTimeout(20)`) a échoué une fois sous charge, sans rapport avec L7 (passe en isolé).
