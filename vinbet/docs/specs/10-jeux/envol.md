# Fiche jeu — Envol (fiche complète, L6)

> **Statut :** ✅ **fiche complète validée par le porteur du projet le 8/12/2026** (décisions E-1 à E-10 du § 13, sans modification) · fiche courte validée le 6/12/2026 · **Lot :** L6 · **Prérequis :** docs 09 (socle : RNG, plafonds, cycle de vie d'un pari), 04 § 2 sexies, 05 § 3 sexies, 07, 11 § 2 sexies, 13 § V4 quinquies, 14.

| | |
|---|---|
| Slug (URL `/jeux/envol`) | `envol` |
| Nom affiché (modifiable en base) | Envol |
| `engine_type` | `crash` |
| Mode | temps réel : **une salle** (un Durable Object `CrashRoom`, DF-17), manches enchaînées |
| Statut au lancement du lot | `coming_soon` ; passage à `live` par un simple `UPDATE games` après validation du porteur du projet |

## 1. Principe (en français simple)

Une fusée décolle : un multiplicateur part de ×1,00 et monte de plus en plus vite. À un moment tiré par le serveur — le même pour tous les joueurs de la manche — la fusée « s'envole » (fin de la manche). Avant le départ, le joueur mise ; pendant le vol, il peut **encaisser** quand il veut : il reçoit sa mise multipliée par le multiplicateur de cet instant. S'il n'a pas encaissé avant l'envol, sa mise est perdue. Il peut aussi choisir à l'avance un **encaissement automatique** (« encaisser à ×2,00 »).

## 2. Phases d'une manche

| Phase | Durée | Ce qui se passe |
|---|---|---|
| `BETTING` | **10 s** (`bettingMs`) | la manche est ouverte : engagement publié (`commitment`), mises acceptées |
| `RUNNING` | de **1 s** (au moins) à ~99 s | le multiplicateur monte ; encaissements acceptés ; fin à l'instant `runMs` calculé à partir du résultat |
| `ENDED` | **5 s** (`endedMs`) puis nouvelle manche | résultat et graine révélés, paris réglés ; l'écran affiche « Envolé à ×… » |
| `CANCELLED` | — | manche abandonnée (doc 09 § 8) : paris remboursés |

Une manche dure donc **entre 16 et ~115 s**. Les phases suivent des **horodatages stockés** (jamais un compteur en mémoire) : `bettingEndsAt`, `startedAt`, `endedAt`.

## 3. Résultat de la manche

Entrées : `serverSeed`, `nonce` (n° de manche), configuration de la manche (`rtpBp = 9700`, `capM100 = 100 000`).

```
U      = uniforme 53 bits de HMAC-SHA256(serverSeed, "vinbet:v1:crash:<nonce>:0")        (doc 09 § 2)
M100   = clamp( ⌊ rtpBp · 2^53 / ( 100 · (2^53 − U) ) ⌋ , 100 , capM100 )                (BigInt, entier)
```

- `M100` est le **multiplicateur final en centièmes** (`133` = ×1,33). Il vaut au moins `100` (×1,00).
- **Loi** : pour tout seuil entier `k ∈ [101, capM100]`, `P(M100 ≥ k) = rtpBp / (100·k)`. Donc encaisser à ×x (x ≥ 1,01) gagne avec la probabilité `0,97 / x` et rapporte `x` : **l'espérance vaut 97 % de la mise, quelle que soit la stratégie** (le RTP ne dépend pas du moment choisi). `P(M100 = 100)` = **≈ 3,96 %** (la fusée s'envole sans décoller : 1 manche sur 25 environ), `P(M ≥ ×2) = 48,5 %`, `P(M ≥ ×10) = 9,7 %`, `P(M ≥ ×100) = 0,97 %`, `P(M = plafond ×1 000) ≈ 0,097 %`.
- **Plafond de la manche** (`capM100`) : à ce multiplicateur la manche se termine **et tous les paris encore en vol sont encaissés au plafond** (pas de perte) : le RTP reste exactement 97 %.
- Valeurs de contrôle : doc 09 § 2 (graine de test, manches 1 à 5 → `133, 179, 160, 603, 159`).

## 4. Courbe du multiplicateur (affichage et instant d'encaissement)

`m100(t) = ⌊ 100 · e^(0,00007 · t) ⌋` avec `t` = millisecondes écoulées depuis `startedAt` (soit **×2 à 9,9 s, ×10 à 32,9 s, ×100 à 65,8 s, ×1 000 à 98,7 s**). Le serveur annonce `rateMicro = 70` (taux par milliseconde en millionièmes) dans `round_start` ; le client dessine la même courbe avec cette constante, **sans que le serveur diffuse chaque valeur** (une seule émission au départ). L'exponentielle n'est utilisée que pour **choisir à quel `m100` tombe un encaissement et quand finit la manche** ; ni le résultat ni un paiement ne dépendent d'un flottant au-delà de cette lecture :

- Instant de fin : `runMs = max(1000, ⌈ ln(M100/100) / 0,00007 ⌉)` (donc une manche à ×1,00 reste 1 s à l'écran avant « Envolé »).
- Un encaissement **manuel** reçu à l'instant serveur `t` (depuis `startedAt`) réussit si `m100(t) ≤ M100`, au multiplicateur `m100(t)` ; sinon `too_late`. Un encaissement reçu après `runMs` est **toujours** refusé même si l'alarme de fin n'a pas encore été traitée (la décision se fait sur l'horloge, pas sur l'état).
- Un encaissement **automatique** à `a` (`auto_cashout_m100`, 101 ≤ a ≤ `capM100`) réussit **si `a ≤ M100`**, au multiplicateur **exactement `a`** (paiement `⌊S·a/100⌋`), indépendamment de la latence.
- Le paiement `W = min(⌊S × m / 100⌋, maxPayout)` (doc 09 § 5) ; si `⌊S·m/100⌋` atteint `maxPayout` avant la fin, le pari est encaissé automatiquement au multiplicateur `⌈ maxPayout·100 / S ⌉` (borné par le plafond de manche).

## 5. Paris

- Un joueur `ACTIVE` mise **pendant `BETTING` seulement**, **un pari par manche** (G-6), mise entière `minBet = 250` à `maxBet = 500 000` XOF (valeurs de `games.config`, doc 09 § 3), encaissement automatique facultatif.
- **La mise à la dernière milliseconde** : le placement et le passage `BETTING → RUNNING` sont **ordonnés par la base** : le pari lit la manche `FOR SHARE` dans sa transaction, le passage à `RUNNING` est un `UPDATE` qui attend les placements en cours. Un pari qui n'a pas été validé avant ce passage reçoit `round_closed` et **n'est pas débité** (la transaction entière est annulée).
- Un pari accepté ne peut ni être annulé, ni modifié par le joueur.
- Le joueur n'est informé que de **son** pari ; les autres joueurs sont agrégés (`count`, `total`), jamais nommés (E-9).

## 6. Protocole WebSocket

Connexion : `GET /api/games/envol/ws` (en-tête `Upgrade: websocket`). Le Worker vérifie **avant** de transmettre au Durable Object : méthode, `Origin` strictement égal à `APP_ORIGIN` (sinon `403 origin_forbidden`, protection contre le détournement de WebSocket), session valide et `ACTIVE` (`401`/`403`), jeu `live` (sinon `409 game_unavailable`), quota `GAME_LIMITER` (30 ouvertures / 60 s / IP). Il joint l'identité du joueur au Durable Object par des en-têtes **internes** (les en-têtes de même nom envoyés par le client sont supprimés). Jamais de jeton dans l'URL.

Messages JSON (un message ≤ **1 Kio**, schémas Valibot stricts dans `packages/shared/src/games/protocol.ts`, champ `v: 1` et `t` = type) :

| Sens | `t` | Contenu |
|---|---|---|
| S→C | `hello` | `serverTime`, `limits {minBet, maxBet, maxPayout, capM100}`, `round {id, nonce, phase, commitment, bettingEndsAt, startedAt, endedAt, resultM100, serverSeed}` (les deux derniers **null** avant la fin), `myBet` (ou `null`), `history` (20 dernières manches : `id, nonce, resultM100`), `online` |
| S→C | `round_open` | `id, nonce, commitment, bettingEndsAt` |
| S→C | `bets` | `count, total` (agrégat, au plus 1 / s pendant `BETTING`) |
| S→C | `round_start` | `id, startedAt, rateMicro` |
| S→C | `bet_accepted` / `bet_rejected` | `clientRef` + `bet {id, stake, autoCashoutM100}` / `code` |
| S→C | `cashed_out` / `cashout_rejected` | `betId, m100, payout` / `betId, code` |
| S→C | `round_end` | `id, resultM100, serverSeed, endedAt, you {betId, status, payout}` (ou `null`) |
| S→C | `pong` / `error` | `n, serverTime` / `code` |
| C→S | `place_bet` | `clientRef` (UUID), `stake`, `autoCashoutM100?` |
| C→S | `cash_out` | `betId` |
| C→S | `ping` | `n` |

Codes d'erreur de jeu (ajoutés au catalogue `packages/shared/src/errors.ts`, doc 05 § 4) : `bet_out_of_range`, `round_closed`, `already_bet`, `too_late`, `game_unavailable`, `insufficient_funds` (existant), `rate_limited` (existant). **Aucun message ne porte un solde** (relu par `GET /api/wallet`, DF-32).

Règles de socket : ≤ **5 messages/s** par socket (au-delà : fermeture `1008`) ; message invalide ou trop gros : fermeture `1008` ; au plus **2 sockets par joueur** (le plus ancien est fermé, code `4000`) ; `clientRef` rejoué = même réponse, aucun second pari ; un message d'un type inconnu est ignoré. Les sockets utilisent l'**API Hibernation** (le Durable Object dort entre deux messages) ; les transitions de phase sont des **alarmes**, jamais un `setInterval`.

## 7. Durable Object `CrashRoom` (une instance, nom fixe `envol:main`)

- **État dans le stockage du Durable Object** : numéro de manche, phase, `serverSeed`, `M100` (calculé à l'ouverture), horodatages, liste des paris de la manche (`betId, userId, stake, autoCashoutM100`, statut). Rien n'est gardé « en mémoire seulement ».
- **Ouverture** : lit `games.status` et `games.config` (instantané) ; `live` seulement. Génère la graine, calcule `commitment`, `INSERT game_rounds (BETTING)` en base **avant** de publier `round_open` ; si la base répond mal : nouvel essai à 2 s (jamais de manche sans ligne en base).
- **Départ** : `UPDATE game_rounds SET status = 'RUNNING', started_at = now()` (attend les placements en cours, § 5), puis `startedAt` = l'heure retournée par la base ; `alarm()` programmée à `startedAt + runMs`.
- **Fin** : calcule les encaissements automatiques (`a ≤ M100`) et les pertes ; `UPDATE game_rounds SET status='ENDED', server_seed=…, result_m100=…` puis règlement des paris **par lots de 50** (une transaction par lot, `settleBet`, garde `WHERE status='PLACED'`) ; diffuse `round_end` ; nouvelle ouverture après `endedMs`.
- **Réveil après coupure ou redéploiement** : recalcule la phase à partir des horodatages stockés ; une manche dont `startedAt + runMs` est passé est terminée immédiatement (les encaissements manuels manqués ne sont pas rétroactifs, les automatiques sont réglés) ; une manche `BETTING` périmée est démarrée ou annulée selon l'horloge.
- **Cron `*/5`** (filet, doc 09 § 8) : règle de façon déterministe les paris `PLACED` d'une manche `ENDED`, annule et rembourse une manche bloquée depuis plus de 10 min, alerte `round.stalled`.
- La salle ne s'ouvre qu'à un **réveil explicite** (connexion d'un joueur ou cron) tant que `live` ; **sans aucun joueur connecté**, elle peut s'endormir (aucune manche à vide en boucle) ; une manche entamée va toujours à son terme.

## 8. Encaissement, déconnexion et reprise

- **Déconnexion pendant la manche** : le pari **reste actif**. Sans encaissement automatique, il suit la fusée jusqu'à l'envol. Le front le dit à la prise de pari (« Si vous quittez la page, votre pari reste en jeu ») et propose l'encaissement automatique (E-5).
- **Reconnexion** : `hello` rend l'état courant, `myBet` et la phase ; si la manche est finie, le joueur voit le résultat. Reconnexion automatique du client avec attente 1, 2, 4, 8 puis 15 s.
- **Double clic sur « Encaisser »** : au plus un règlement (garde de statut) ; le second reçoit la même réponse.
- **Encaissement non confirmé** (réponse perdue) : le joueur relit son pari à la reconnexion (`myBet`) ; le solde se relit par le portefeuille.
- **Latence** : l'encaissement manuel est jugé à l'instant de **réception** par le serveur ; le multiplicateur payé est celui du serveur, annoncé dans `cashed_out` (il peut différer de quelques centièmes de ce que le client affichait). Le texte d'aide du jeu le dit.

## 9. Interface (doc 11 § 2 sexies)

États de l'écran `/jeux/envol` : `connexion en cours` · `mises ouvertes` (compte à rebours, mise, raccourcis, encaissement automatique, « Miser ») · `pari placé` (en attente du départ) · `en vol` (multiplicateur géant, bouton « Encaisser ×… · … FCFA » sur toute la largeur, Espace au clavier) · `encaissé` (gain) · `envolé` (résultat, perte) · `reconnexion` (bandeau) · `jeu en maintenance`. Historique des 20 dernières manches (pastilles), nombre de paris et mise totale de la manche, lien « Vérifier » vers `/verifier?round=<id>`. Annonce d'état pour lecteur d'écran (`aria-live="polite"`) à **chaque changement de phase**, jamais à chaque valeur du multiplicateur ; `prefers-reduced-motion` : aucune animation, seulement le nombre. Aucun son. Aucun texte juridique (emplacement du doc 15).

## 10. Configuration (`games.config` d'Envol, instantané par manche)

```json
{ "minBet": 250, "maxBet": 500000, "maxPayout": 5000000, "rtpBp": 9700,
  "capM100": 100000, "bettingMs": 10000, "endedMs": 5000, "rateMicro": 70, "minAutoCashoutM100": 101 }
```
Tous entiers. `rateMicro` borné à `[20, 200]`, `bettingMs` à `[5 000, 30 000]`, `endedMs` à `[3 000, 15 000]`, `capM100` à `[200, 1 000 000]`.

## 11. Critères d'acceptation (→ tests)

1. **Étant donné** la graine de test du doc 09 § 2, **alors** les manches 1 à 5 donnent `133, 179, 160, 603, 159` (TypeScript du Worker et du navigateur).
2. **Étant donné** la simulation d'un million de manches, **alors** le RTP de chaque stratégie (×1,5, ×2, ×5, ×10, ×100) est dans ±4 écarts-types de 97 %.
3. **Étant donné** une mise de 1 000 et `M100 = 250` avec encaissement automatique à `200`, **alors** `WON`, `W = 2 000`, `user_cash` +2 000, une seule `bet_win` ; avec encaissement à `300` → `LOST`, aucune écriture de gain.
4. **Étant donné** `M100 = 100`, **alors** aucun encaissement n'est possible (manuel : `too_late` ; automatique ≥ 101 : perdu) et tous les paris sont `LOST`.
5. **Étant donné** un encaissement manuel reçu avant `startedAt + runMs` à un instant où `m100(t) ≤ M100`, **alors** `cashed_out` avec `m100(t)` et paiement ⌊S·m100/100⌋ ; reçu après, **alors** `cashout_rejected: too_late` et pari `LOST`.
6. **Étant donné** un pari ouvert pendant que la manche passe à `RUNNING`, **alors** soit il est validé avant (débité, `PLACED`), soit `round_closed` (aucune écriture) — jamais d'état intermédiaire ; testé par concurrence.
7. **Étant donné** la même `clientRef` rejouée ×5, **alors** un seul pari et un seul débit ; un second pari dans la même manche → `already_bet`.
8. **Étant donné** une mise < 250, > 500 000, ou un encaissement automatique < 101 ou > plafond, **alors** `bet_out_of_range`.
9. **Étant donné** un paiement qui dépasserait `maxPayout`, **alors** encaissé automatiquement au plafond, sans dépasser 5 000 000, et `check:invariants` reste vert.
10. **Étant donné** le plafond de manche (`capM100`), **alors** tous les paris encore en vol sont encaissés au plafond.
11. **Étant donné** une coupure du Durable Object en plein vol (état rechargé, horloge avancée), **alors** la manche se termine, les automatiques sont réglés, les autres perdus, sans double paiement.
12. **Étant donné** une manche `CANCELLED`, **alors** chaque pari est remboursé une fois (`bet_refund`), I6b vert.
13. **Étant donné** une `Origin` étrangère, une session absente ou non `ACTIVE`, un jeu non `live`, **alors** la connexion est refusée (`403`/`401`/`409`) ; un message > 1 Kio, invalide ou au-delà de 5/s ferme la socket `1008`.
14. **Étant donné** une manche en cours, **alors** aucun message, aucune réponse d'API ni aucun log ne contient sa graine ni son résultat avant `ENDED` ; après, la page `/verifier` confirme engagement et résultat.
15. **Étant donné** `games.status = 'maintenance'`, **alors** la manche en cours se termine et se règle, aucune nouvelle ne s'ouvre, les joueurs voient « Jeu en maintenance ».
16. E2E : un joueur dépose en base, mise sur Envol, encaisse, voit son solde relu ; un autre perd ; la vérification publique de la manche réussit ; thèmes encre et indigo lisibles ; aucune erreur console.

## 11 bis. Constaté à l'implémentation (L6)

- **Salle** : `CrashRoom` est un Durable Object **SQLite** (Hibernation WebSocket, alarmes) nommé `<slug>:main` ; la logique est dans `CrashRoomCore` (horloge, stockage, transport, accès SQL injectés), testée avec une horloge simulée sur la vraie base. Une seule horloge côté salle : `betting_ends_at` et `started_at` viennent de la base (`now()`), jamais du client.
- **Placement** : une seule transaction (session et joueur `ACTIVE`, rejeu par `(user, clientRef)`, manche lue `FOR SHARE` en `BETTING` **et** `betting_ends_at > now()`, bornes, `already_bet`, mise via `postEntry`, `INSERT bets`). `stake_entry_id` est `NOT NULL`. Un `clientRef` d'une manche passée est refusé (`validation_failed`).
- **Règlement** : `settleBet` verrouille la ligne (`FOR UPDATE … WHERE status = 'PLACED'`), écrit dans le grand livre puis met à jour le pari, dans la même transaction. Lots de 50 ; en cas d'échec, nouvel essai toutes les 5 s jusqu'à `ended + 60 s`, puis le cron `*/5` (`runGameJobs`) prend le relais. Journaux : `round.exposure`, `bet.large_win`, `round.stalled`, `bet.settle_failed` (jamais de graine, de joueur en clair ni de numéro).
- **Encaissement** : refusé (`validation_failed`) tant que le multiplicateur serveur ne dépasse pas ×1,00 (sinon la mise serait toujours rendue) ; refusé `too_late` si la fusée s'est envolée à la réception. **Le front désactive donc le bouton « Encaisser » jusqu'à ×1,01** (constaté par l'E2E : un clic à ×1,00 recevait « Demande refusée »).
- **Front** : l'unité « FCFA » vient de `formatXof` (ne pas l'ajouter dans les textes). Reconnexion 1, 2, 4, 8 puis 15 s ; trois premiers essais ratés → écran d'échec avec « Réessayer » ; décalage d'horloge pris sur le meilleur aller-retour de `hello`/`ping`. La CSP `connect-src 'self'` suffit à la WebSocket de même origine (aucun `wss:` ajouté) ; le proxy de `vite dev` transmet les WebSocket (`ws: true`).
- **Tests** : API 457 (placement, concurrence, salle avec horloge simulée, routes, migration montée/descendue/remontée), `packages/shared` 124 (vecteurs, **simulation de 1 M de manches**, courbe, protocole), web 151 (réducteur, connexion, formats, vérificateur). E2E `envol.spec.ts` : le jeu est passé `live` en SQL le temps du fichier puis **remis à son statut d'origine** ; le gagnant rejoue jusqu'à 8 manches si la fusée s'envole avant son encaissement (résultat aléatoire) ; un second joueur perd ; la page `/verifier` confirme engagement et résultat sans connexion ; thèmes encre et indigo lisibles, aucune erreur de console (le `401` de `GET /api/me` d'un visiteur anonyme est toléré).
- **Mise en production** : Envol reste `coming_soon` (E-10). Passage à `live` : `UPDATE games SET status = 'live' WHERE slug = 'envol'`, sur accord du porteur du projet.

## 12. Hors périmètre (L6)

Chat, liste nominative des joueurs, double pari, plusieurs salles, graine client en manche collective, bonus/promotions, sons, limites de jeu responsable du joueur (points d'extension du doc 15, L8).

## 13. Décisions à valider (propres à Envol)

| N° | Proposition | Statut |
|---|---|---|
| E-1 | Phases : **10 s** de mises, vol de **1 à ~99 s**, **5 s** d'affichage du résultat. | ✅ validée le 8/12/2026 |
| E-2 | Courbe `m(t) = e^(0,07·t)` : ×2 à ~10 s, ×10 à ~33 s, ×100 à ~66 s. | ✅ validée le 8/12/2026 |
| E-3 | **Plafond ×1 000** par manche, paris encore en vol encaissés au plafond (RTP intact). | ✅ validée le 8/12/2026 |
| E-4 | Encaissement automatique à partir de **×1,01** (jusqu'au plafond). | ✅ validée le 8/12/2026 |
| E-5 | En cas de déconnexion, **le pari reste en jeu** (pas d'encaissement automatique implicite) ; avertissement affiché à la mise. | ✅ validée le 8/12/2026 |
| E-6 | **Une seule salle** (`envol:main`) ; d'autres salles = évolution. | ✅ validée le 8/12/2026 |
| E-7 | Un encaissement manuel est payé au **multiplicateur du serveur à la réception** (pas celui affiché par le client). | ✅ validée le 8/12/2026 |
| E-8 | **Historique public de 20 manches** et vérification publique de chaque manche terminée. | ✅ validée le 8/12/2026 |
| E-9 | **Aucun joueur nommé** : seuls le nombre de paris et la mise totale sont diffusés. | ✅ validée le 8/12/2026 |
| E-10 | Envol passe en `live` **seulement sur votre accord**, après la recette de L6 (simple `UPDATE games`). | ✅ validée le 8/12/2026 |

## 14. Interdits

- Ne jamais calculer ni conserver côté client le résultat, la graine ou l'instant de fin ; ne jamais faire confiance à un horodatage client.
- Ne jamais diffuser la graine ni le résultat d'une manche avant son `ENDED`.
- Ne jamais autoriser un pari hors phase `BETTING`, hors bornes, sans session `ACTIVE`, ni un second pari dans la même manche.
- Ne jamais coder en dur mise, RTP, plafond, durées ou nom du jeu.
- Ne jamais régler un pari sans la garde de statut ni hors `postEntry()`.
