# 05 — Contrat d'API

> **Statut :** ✅ **validé par le porteur du projet le 6/12/2026** (délais OTP progressifs, 50/50 des thèmes) · **Périmètre actuel : routes de L0 et de L1, plus le catalogue L2 (§ 3 bis — *validé le 6/12/2026*) ; portefeuille L3 (§ 3 ter — ⏳ en attente de validation).** Chaque lot **ajoute** ses routes ici avant de coder (L2 catalogue, L3 portefeuille, L4 dépôts…).
> **Conventions générales :** doc 02 § 5 — préfixe `/api`, JSON `application/json; charset=utf-8`, succès = ressource directe, listes `{ items, nextCursor }`, erreur unique `{ "error": { "code", "message", "details?" } }`, `X-Request-Id` sur chaque réponse, `Cache-Control: no-store` par défaut, mutation = session valide (sauf routes d'auth) **et** `Origin` = origine du site, `Idempotency-Key` seulement pour les intentions d'argent (aucune route d'auth).
> Les schémas de requête et de réponse sont des **schémas Valibot** dans `packages/shared/src/schemas/` (front et API partagent le même code).

## 1. Récapitulatif

| Méthode et chemin | Auth | Lot | Cache | Quota (par IP, en plus des quotas OTP du doc 06) |
|---|---|---|---|---|
| `GET /api/health` | public | L0 | `no-store` | 30 req / 60 s |
| `GET /api/auth/preselect` | public | L1 | `no-store` | 120 req / 60 s (limiteur `READ_LIMITER` partagé avec `GET /api/me`) |
| `POST /api/auth/otp/start` | public (+ Turnstile) | L1 | `no-store` | 20 req / 60 s |
| `POST /api/auth/otp/verify` | public | L1 | `no-store` | 20 req / 60 s |
| `GET /api/me` | session (tout statut sauf `SUSPENDED`) | L1 | `no-store` | 120 req / 60 s |
| `PATCH /api/me` | session `PENDING_PROFILE` | L1 | `no-store` | 20 req / 60 s |
| `POST /api/auth/logout` | session (tout statut) | L1 | `no-store` | 20 req / 60 s |
| `GET /api/games` | public | L2 | **`public, max-age=30`** + `ETag` | 120 req / 60 s (`READ_LIMITER`) |
| `GET /api/games/:slug` | public | L2 | **`public, max-age=30`** + `ETag` | 120 req / 60 s (`READ_LIMITER`) |
| `GET /api/wallet` | session `ACTIVE` | L3 | `no-store` | 120 req / 60 s (`READ_LIMITER`) |
| `GET /api/wallet/transactions` | session `ACTIVE` | L3 | `no-store` | 120 req / 60 s (`READ_LIMITER`) |
| `GET /api/_dev/last-otp` | **`APP_ENV=local` seulement** | L1 | `no-store` | — |

Les quotas « par IP » utilisent le binding Workers Rate Limiting (`AUTH_LIMITER`, clé = `CF-Connecting-IP`) ; dépassement → `429 rate_limited` + `Retry-After`. Ils s'ajoutent aux **délais progressifs** par numéro et par IP (compteurs en base, doc 06 § 2) ; il n'y a **aucun plafond par pays ni global**.

## 2. Types communs

```jsonc
// Me — le propriétaire voit son numéro complet ; aucun autre appelant n'y a accès
{ "id": "6f1c…", "phone": "+22670123456", "country": "BF", "firstName": null, "lastName": null,
  "status": "PENDING_PROFILE", "createdAt": "2026-12-06T18:02:11.482Z" }
```
`status` ∈ `PENDING_PROFILE | ACTIVE` (un `SUSPENDED` n'obtient jamais de session). Dates ISO 8601 UTC (DF-33).

## 3. Routes

### `GET /api/health` (L0)
`200 {"status":"ok","db":"ok","version":"<sha>"}` · `503 {"status":"degraded","db":"down"}` · `429 rate_limited`. Aucun détail interne.

### `GET /api/auth/preselect`
Pays à présélectionner dans le sélecteur (doc 03 § 3), d'après `request.cf.country` via `defaultCountryFor`.
`200 { "country": "SN" }` — toujours l'un des 7 codes (repli `BF`).

### `POST /api/auth/otp/start`
Requête :
```json
{ "country": "BF", "phone": "70 12 34 56", "turnstileToken": "0.abcd…" }
```
- `country` ∈ `COUNTRY_CODES` ; `phone` : saisie libre de 1 à 25 caractères (espaces, tirets, `+`, `00` tolérés) ; `turnstileToken` : chaîne de 1 à 2 048 caractères.
- Le serveur normalise (doc 03 § 2) et **recalcule le pays à partir du numéro**.

Réponse `200` (identique que le compte existe ou non) :
```json
{ "challengeId": "b7e0…", "country": "BF", "phoneMasked": "+226•••••456",
  "expiresAt": "2026-12-06T18:07:11.482Z", "resendAvailableAt": "2026-12-06T18:02:11.482Z" }
```
| Erreur | Statut | `details` |
|---|---|---|
| `validation_failed` | 400 | `{ "fields": ["phone"] }` |
| `country_not_supported` | 422 | — (**aucun SMS**) |
| `phone_invalid` | 422 | `{ "hint": "bj_add_01" }` (Bénin seulement, doc 03 § 2) |
| `phone_not_mobile` | 422 | — |
| `turnstile_failed` | 403 | — |
| `otp_resend_too_soon` | 429 | `{ "retryAfterSeconds": 41 }` (délai **progressif** par numéro, doc 06 § 2) |
| `otp_rate_limited` | 429 | `{ "retryAfterSeconds": 900 }` (délai progressif par IP, ou blocage 1 h d'un numéro) |
| `sms_unavailable` | 503 | — |

### `POST /api/auth/otp/verify`
Requête : `{ "challengeId": "b7e0…", "code": "482913" }` — `challengeId` UUID ; `code` = exactement 6 chiffres (`^[0-9]{6}$`).
Réponse `200` + `Set-Cookie` de session (doc 06 § 5) :
```json
{ "user": { "id": "6f1c…", "phone": "+22670123456", "country": "BF", "firstName": null,
            "lastName": null, "status": "PENDING_PROFILE", "createdAt": "…" },
  "isNewUser": true }
```
| Erreur | Statut | `details` |
|---|---|---|
| `validation_failed` | 400 | — |
| `otp_invalid` | 422 | `{ "attemptsLeft": 3 }` (absent si défi inconnu, déjà utilisé ou remplacé) |
| `otp_expired` | 422 | — |
| `otp_locked` | 429 | — |
| `account_suspended` | 403 | — |

### `GET /api/me`
`200 Me` · `401 unauthenticated`. Autorisé aux comptes `PENDING_PROFILE`.

### `PATCH /api/me`
Requête : `{ "firstName": "Awa", "lastName": "Traoré" }` (règles du doc 06 § 2). Réservé à un compte `PENDING_PROFILE`.
`200 Me` (statut `ACTIVE`) · `400 validation_failed` (`details.fields`) · `401` · `409 profile_already_completed`.

### `POST /api/auth/logout`
Corps vide. `204` + `Set-Cookie` d'effacement. Idempotent : sans session valide, répond quand même `204` (efface le cookie).

### `GET /api/_dev/last-otp?phone=%2B22670123456` (local seulement)
`200 { "challengeId": "b7e0…", "code": "482913", "phone": "+22670123456" }` · (local aussi : `POST /api/_dev/otp-reset` et `POST /api/_dev/auth-reset`, `204`, pour l'E2E) · `404 not_found` si aucun SMS fictif pour ce numéro, **et toujours `404` hors `APP_ENV=local`** (test automatisé).

## 3 bis. Catalogue (L2)

Seule dérogation à `no-store` (DF-32) : ces deux routes ne contiennent **aucune donnée personnelle** et ne dépendent d'aucun cookie (aucun `Set-Cookie`, pas de `Vary: Cookie`).

```jsonc
// Game
{ "id": "…uuid…", "slug": "envol", "name": "Envol", "tagline": "Une fusée décolle : …",
  "engineType": "crash", "status": "coming_soon", "thumbnailPath": null }
```
`status` ∈ `coming_soon | live | maintenance` (un jeu `hidden` n'est jamais renvoyé). `engineType` : chaîne libre, le front ignore ce qu'il ne connaît pas. `thumbnailPath` : chemin local (`/…`) ou `null`.

### `GET /api/games`
`200 { "items": [Game, …], "nextCursor": null }` — jeux non `hidden`, triés par `sort_order` puis `name`. Pas de pagination (≤ 50 jeux) ; `nextCursor` reste `null` pour respecter la forme des listes.

### `GET /api/games/:slug`
`200 Game` · `404 not_found` si le slug est inconnu, mal formé ou `hidden` (même réponse dans les trois cas).

### Cache
- `Cache-Control: public, max-age=30` : un changement en base est visible partout en **30 s au plus** (pas de purge à gérer).
- `ETag` fort = SHA-256 (tronqué à 128 bits, base64url) du corps JSON, entre guillemets. `If-None-Match` correspondant → `304` sans corps, mêmes en-têtes de cache et de sécurité.
- Les réponses d'erreur (404, 429, 5xx) restent en `no-store`.

## 3 ter. Portefeuille (L3) — ⏳ en attente de validation

Données **financières personnelles** : `Cache-Control: no-store` partout (DF-32), jamais de `Vary`-cache, jamais de `ETag`. Accès `withDb` → `requireSession` → `requireActive` (un `PENDING_PROFILE` reçoit `403 profile_incomplete`). Ces routes sont en **lecture seule** : le front ne peut créer ni modifier aucun montant (les écritures viennent des lots L4 à L6, côté serveur). Aucun paramètre ne désigne un compte ou un utilisateur : on ne lit que **le portefeuille de la session**.

```jsonc
// Wallet — montants en entiers XOF (DF-06)
{ "currency": "XOF", "available": 12500, "onHold": 3000, "asOf": "2026-12-06T18:02:11.482Z" }

// WalletTransaction — une écriture ayant modifié le solde DISPONIBLE (compte user_cash)
{ "id": "…uuid de l'écriture…", "kind": "deposit", "amount": 5000, "balanceAfter": 12500,
  "createdAt": "2026-12-06T18:02:11.482Z" }
```
- `available` = compte `user_cash` ; `onHold` = compte `user_withdraw_hold` (retraits en cours) ; les deux lus **dans la même requête SQL** (même instantané). `asOf` = heure du serveur.
- `kind` ∈ `deposit | withdrawal_hold | withdrawal_release | bet_stake | bet_win | bet_refund | adjustment`. `withdrawal_settle` n'y figure **pas** (il ne modifie pas le disponible). Le front traite un `kind` inconnu comme « Opération ».
- `amount` : entier **signé** ≠ 0 (variation du disponible) ; `balanceAfter` : disponible juste après cette écriture.
- Aucune autre donnée (ni référence interne, ni note d'ajustement, ni identifiant de compte).

### `GET /api/wallet`
`200 Wallet` · `401 unauthenticated` · `403 profile_incomplete`.

### `GET /api/wallet/transactions?limit=20&cursor=…`
- `limit` : entier 1 à 50, défaut **20**. `cursor` : chaîne opaque renvoyée par la page précédente (≤ 64 caractères, `[A-Za-z0-9_-]`), absente pour la première page. Tout autre paramètre est ignoré.
- `200 { "items": [WalletTransaction, …], "nextCursor": "…" | null }` — **du plus récent au plus ancien** (ordre du grand livre, `account_seq` décroissant, pas la date). `nextCursor = null` sur la dernière page.
- Pagination **stable** : une écriture ajoutée entre deux pages ne décale pas les pages suivantes (le curseur désigne un rang, pas un décalage).
- `400 validation_failed` (`limit` hors bornes ou non entier, `cursor` mal formé ou illisible) · `401` · `403 profile_incomplete`.

## 4. Nouveaux codes d'erreur (à ajouter à `packages/shared/src/errors.ts`)

| Code | Statut | Message (français, affichable) |
|---|---|---|
| `country_not_supported` | 422 | « Ce pays n'est pas pris en charge. » |
| `phone_invalid` | 422 | « Ce numéro n'est pas valide. » |
| `phone_not_mobile` | 422 | « Veuillez saisir un numéro de téléphone mobile. » |
| `turnstile_failed` | 403 | « La vérification de sécurité a échoué. Réessayez. » |
| `otp_resend_too_soon` | 429 | « Veuillez patienter avant de demander un nouveau code. » |
| `otp_rate_limited` | 429 | « Trop de demandes de code. Réessayez plus tard. » |
| `otp_invalid` | 422 | « Code incorrect. » (le front ajoute les essais restants depuis `details`) |
| `otp_expired` | 422 | « Ce code a expiré. Demandez-en un nouveau. » |
| `otp_locked` | 429 | « Trop d'essais. Demandez un nouveau code. » |
| `sms_unavailable` | 503 | « Impossible d'envoyer le SMS pour le moment. Réessayez. » |
| `profile_incomplete` | 403 | « Complétez votre profil pour continuer. » |
| `profile_already_completed` | 409 | « Votre profil est déjà complété. » |
| `account_suspended` | 403 | « Ce compte est suspendu. » |
| `insufficient_funds` | 422 | « Solde insuffisant. » *(L3 ; levée par les routes d'argent des lots L4 à L6 quand `postEntry()` refuse un débit)* |
| `idempotency_conflict` | 409 | « Cette opération a déjà été enregistrée avec d'autres paramètres. » *(L3 ; même clé d'idempotence, contenu différent)* |

Les messages ne confirment jamais l'existence d'un compte et ne contiennent aucun détail technique.

## 5. Critères d'acceptation (→ tests de contrat)

1. **Étant donné** chaque route du § 1, **alors** la réponse porte `X-Request-Id`, `Cache-Control: no-store` et les en-têtes de sécurité du doc 13.
2. **Étant donné** un `POST` sans `Origin` ou avec une autre origine, **alors** `403 origin_forbidden` (y compris `otp/start`).
3. **Étant donné** un corps JSON invalide, trop gros (> 4 Ko) ou avec un champ inconnu, **alors** `400 validation_failed` sans détail technique.
4. **Étant donné** un `code` de 5 chiffres, de 7 chiffres ou non numérique, **alors** `400 validation_failed` et **aucun compteur d'essais** n'est consommé.
5. **Étant donné** un compte `PENDING_PROFILE`, **quand** `GET /api/me`, **alors** 200 ; toute route authentifiée hors `me`/`logout` (dès L3 `/api/wallet`) → `403 profile_incomplete`.
6. **Étant donné** les 7 `exampleNational`, **quand** `otp/start`, **alors** 200 avec `phoneMasked` ne contenant jamais le numéro complet.
7. **Étant donné** `GET /api/auth/preselect` avec `cf.country=FR`, **alors** `BF` ; avec `SN`, `SN`.
8. **Étant donné** 21 appels en 60 s depuis la même IP sur `otp/start`, **alors** le 21ᵉ → `429 rate_limited`.
9. **Étant donné** chaque schéma de réponse du § 3, **alors** la réponse réelle le satisfait (test de contrat sur les schémas partagés).
10. *(L2)* **Étant donné** la base seedée, **quand** `GET /api/games` sans session, **alors** 200, 5 jeux dans l'ordre `envol, des-duel, la-roue, pile-ou-face, chasse-au-tresor`, `Cache-Control: public, max-age=30`, un `ETag`, aucun `Set-Cookie`.
11. *(L2)* **Étant donné** l'`ETag` reçu, **quand** `GET` avec `If-None-Match`, **alors** 304 sans corps ; après un `UPDATE` du nom d'un jeu, **alors** 200 avec un nouvel `ETag`.
12. *(L2)* **Étant donné** un jeu `hidden`, **alors** absent de la liste et `GET /api/games/<slug>` → 404, identique à un slug inconnu ou `../x`.
13. *(L2)* **Étant donné** un `engine_type` inconnu, **alors** le jeu est listé normalement (200).
14. *(L2)* **Étant donné** les réponses d'erreur du catalogue, **alors** `Cache-Control: no-store`.

15. *(L3)* **Étant donné** un utilisateur `ACTIVE` neuf, **quand** `GET /api/wallet`, **alors** 200 `{ currency: "XOF", available: 0, onHold: 0, asOf }`, `Cache-Control: no-store`, `X-Request-Id`, aucun `ETag`.
16. *(L3)* **Étant donné** un dépôt de 5 000 puis un blocage de retrait de 3 000 postés via `postEntry()`, **alors** `available = 2 000` et `onHold = 3 000` ; les deux montants sont des entiers.
17. *(L3)* **Étant donné** pas de session, **alors** `401` ; **étant donné** un compte `PENDING_PROFILE`, **alors** `403 profile_incomplete` (les deux routes). Un paramètre `?userId=` ou `?accountId=` n'a **aucun effet** : la réponse reste celle de la session.
18. *(L3)* **Étant donné** 25 écritures sur `user_cash`, **quand** `GET /api/wallet/transactions?limit=10` puis les pages suivantes, **alors** 10, 10 puis 5 éléments, du plus récent au plus ancien, sans doublon ni trou, `nextCursor = null` en dernier ; **si** une écriture est ajoutée entre la page 1 et la page 2, **alors** les pages 2 et 3 sont inchangées.
19. *(L3)* **Étant donné** `limit=0`, `limit=51`, `limit=abc`, un `cursor` de 65 caractères ou contenant `;`, **alors** `400 validation_failed`.
20. *(L3)* **Étant donné** deux utilisateurs avec des écritures, **alors** chacun ne voit que les siennes ; un curseur de l'un utilisé par l'autre ne révèle rien de plus que ses propres écritures.
21. *(L3)* **Étant donné** un règlement de retrait (`withdrawal_settle`), **alors** il n'apparaît pas dans l'historique ; `balanceAfter` du premier élément = `available`.
22. *(L3)* **Étant donné** chaque réponse du § 3 ter, **alors** elle satisfait les schémas partagés et ne contient que les champs documentés.
23. *(L3)* **Étant donné** un `LedgerError('insufficient_funds')` levé dans une route, **alors** `422 insufficient_funds` ; `idempotency_conflict` → `409` ; `invalid_entry` → `500` générique sans détail.

## 6. Interdits

- Ne jamais renvoyer le `code_hash`, l'`ip_hash`, le `token_hash` ni le jeton de session dans un corps JSON (le jeton ne passe que par `Set-Cookie`).
- Ne jamais renvoyer le numéro d'un autre utilisateur ni une réponse différente selon l'existence d'un compte (`otp/start`).
- Ne jamais mettre en cache une réponse de ce document, **sauf** `GET /api/games` et `GET /api/games/:slug` (§ 3 bis) et seulement quand elles réussissent.
- Ne jamais accepter un champ non déclaré dans un schéma (`v.strictObject`).
- *(L3)* Ne jamais accepter, dans une route de portefeuille, un identifiant d'utilisateur, de compte ou un montant venant du client pour **lire** un solde ; ne jamais renvoyer l'identifiant d'un compte du grand livre, les références internes (`ref_id`) ni la `note` d'un ajustement.
