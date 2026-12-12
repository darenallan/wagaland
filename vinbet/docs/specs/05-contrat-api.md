# 05 — Contrat d'API

> **Statut :** ✅ **validé par le porteur du projet le 6/12/2026** (délais OTP progressifs, 50/50 des thèmes) · **Périmètre actuel : routes de L0 et de L1, plus le catalogue L2 (§ 3 bis — *validé le 6/12/2026*) ; portefeuille L3 (§ 3 ter — validé et livré le 7/12/2026) ; dépôts L4 (§ 3 quater — *validé le 7/12/2026*) ; retraits L5 (§ 3 quinquies — *validé le 7/12/2026*) ; jeux L6 (§ 3 sexies — *validé le 8/12/2026*) ; jeux instantanés L7 (§ 3 septies — ✅ *validé le 12/12/2026, livré*).** Chaque lot **ajoute** ses routes ici avant de coder (L2 catalogue, L3 portefeuille, L4 dépôts…).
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
| `GET /api/games/:slug/ws` | session `ACTIVE` (WebSocket, `Origin` strict) | L6 | — | 30 ouvertures / 60 s (`GAME_LIMITER`) ; 5 messages/s par socket |
| `GET /api/games/:slug/rounds` | public | L6 | `no-store` | 120 req / 60 s (`READ_LIMITER`) |
| `GET /api/games/:slug/rounds/:id` | public | L6 | `no-store` | 120 req / 60 s (`READ_LIMITER`) |
| `GET /api/wallet` | session `ACTIVE` | L3 | `no-store` | 120 req / 60 s (`READ_LIMITER`) |
| `GET /api/wallet/transactions` | session `ACTIVE` | L3 | `no-store` | 120 req / 60 s (`READ_LIMITER`) |
| `GET /api/deposit/options` | session `ACTIVE` | L4 | `no-store` | 120 req / 60 s (`READ_LIMITER`) |
| `POST /api/deposits` | session `ACTIVE` | L4 | `no-store` | 60 req / 60 s (`DEPOSIT_LIMITER`) + 10 créations/h par joueur (base) |
| `GET /api/deposits/:id` | session `ACTIVE` (propriétaire) | L4 | `no-store` | 120 req / 60 s (`READ_LIMITER`) |
| `POST /api/deposits/:id/refresh` | session `ACTIVE` (propriétaire) | L4 | `no-store` | 60 req / 60 s (`DEPOSIT_LIMITER`) ; serveur : 1 appel / 5 s / dépôt |
| `POST /api/deposits/:id/confirm-otp` | session `ACTIVE` (propriétaire) | L4 | `no-store` | 60 req / 60 s (`DEPOSIT_LIMITER`) + 3 essais par dépôt (base) |
| `GET /api/withdrawal/options` | session `ACTIVE` | L5 | `no-store` | 120 req / 60 s (`READ_LIMITER`) |
| `POST /api/withdrawals/otp` | session `ACTIVE` | L5 | `no-store` | 20 req / 60 s (`AUTH_LIMITER`) + délais progressifs du doc 06 (usage `withdrawal`) |
| `POST /api/withdrawals` | session `ACTIVE` | L5 | `no-store` | 30 req / 60 s (`WITHDRAWAL_LIMITER`) + 5 demandes/h par joueur (base) |
| `GET /api/withdrawals` | session `ACTIVE` | L5 | `no-store` | 120 req / 60 s (`READ_LIMITER`) |
| `GET /api/withdrawals/:id` | session `ACTIVE` (propriétaire) | L5 | `no-store` | 120 req / 60 s (`READ_LIMITER`) |
| `POST /api/withdrawals/:id/cancel` | session `ACTIVE` (propriétaire) | L5 | `no-store` | 30 req / 60 s (`WITHDRAWAL_LIMITER`) |
| `POST /api/webhooks/saspay` | **signature HMAC** (pas de session, pas d'`Origin`) | L4 | `no-store` | 600 req / 60 s par IP |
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

## 3 ter. Portefeuille (L3) — validé et livré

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

## 3 quater. Dépôts (L4) — validé

Règles métier, états, SasPay : **doc 08**. Accès `withDb` → `requireSession` → `requireActive` (sauf le webhook). Réponses `Cache-Control: no-store`, jamais d'`ETag`. Un dépôt n'est visible que de son propriétaire (autrement `404 deposit_not_found`, identique à un id inconnu ou mal formé).

```jsonc
// DepositOptions — réseaux du pays du compte (doc 08 § 3)
{ "country": "BF", "currency": "XOF", "min": 2000, "max": 1000000,
  "degraded": false,                     // true : SasPay injoignable, liste statique du référentiel
  "checkoutFallback": false,             // true : proposer la page hébergée (doc 08 § 9)
  "notice": null,                        // "airtel_only" pour le Niger (DF-07)
  "networks": [ { "code": "orange_bf", "name": "Orange Money",
                  "otp": "before_payment",                      // none | before_payment | after_push
                  "otpInstructions": "Composez #144*82# …",    // texte brut de SasPay, seulement pour before_payment
                  "min": 2000, "max": 500000 } ] }             // plage effective de ce réseau (aucun tarif exposé : les frais s'affichent sur la page de paiement)

// Deposit — montants en entiers XOF
{ "id": "…uuid…", "method": "softpay", "network": "orange_bf", "amount": 5000,
  "phoneMasked": "+226•••••456",         // numéro débité, masqué
  "status": "PENDING",                   // PENDING | CREDITED | FAILED | EXPIRED | REVIEW  (INITIATING est exposé comme PENDING)
  "nextAction": "wait",                  // wait | redirect | confirm_otp | none
  "redirectUrl": null,                   // https: seulement (ou http://localhost en local), si nextAction = redirect
  "failureCode": null,                   // FAILED seulement : initiation_failed | initiation_timeout | provider_failed | provider_cancelled
  "debited": null, "fee": null,          // après CREDITED : ce que le joueur a payé et les frais (entiers)
  "expiresAt": "2026-12-07T19:02:11.482Z", "createdAt": "…", "creditedAt": null }
```

- `nextAction` : `redirect` si SasPay a renvoyé une `checkout_url` ; `confirm_otp` si le réseau est `after_push`, que le dépôt est `PENDING` et que le code n'a pas encore été accepté ; `wait` sinon tant que `PENDING` ; `none` dans tous les états finaux.
- `REVIEW` n'expose aucun motif : l'interface dit « Votre dépôt est en cours de vérification, contactez le support » (texte fixe, `fr.ts`).

### `GET /api/deposit/options`
`200 DepositOptions` · `401` · `403 profile_incomplete`. Le pays est celui **du compte** (aucun paramètre client).

### `POST /api/deposits`
- En-tête **obligatoire** `Idempotency-Key` : UUID généré par le front à l'affichage du formulaire (absent ou mal formé → `400 validation_failed`).
- Corps (`v.strictObject`) : `{ "amount": 5000, "network": "orange_bf", "phone": "70 12 34 56", "otp": "123456" }` ; `phone` : **numéro débité**, saisie libre comme à la connexion (1 à 25 caractères), normalisée avec le **pays du compte** (`phone.ts`, doc 03) ; `network` et `otp` optionnels : `network` absent = **page hébergée** (autorisé seulement si `checkoutFallback`), `otp` = code de **pré-paiement**, obligatoire pour `before_payment`, interdit pour les autres. `amount` : entier ; `otp` : 4 à 8 chiffres.
- `201 Deposit` (créé : `PENDING`, ou, si SasPay n'a pas répondu dans le délai (résultat incertain), exposé `PENDING` avec `nextAction: "wait"` — le cron rejoue avec la même clé, doc 08 §§ 5 et 8) ; rejeu de la même clé et du même corps : `200` avec le même dépôt.
- `400 validation_failed` · `401` · `403 profile_incomplete` · `409 too_many_open_deposits` · `409 idempotency_conflict` · `422 amount_out_of_range` (`details: { min, max }`) · `422 phone_invalid` / `422 phone_not_mobile` (mêmes codes et messages qu'à la connexion) · `422 network_unavailable` · `422 prepayment_otp_required` · `422 deposit_rejected` (refus définitif de SasPay, message générique) · `429 rate_limited` (10 créations/h par joueur, 5/h par numéro débité) · `503 deposit_provider_unavailable` (SasPay a répondu `5xx`/`429` ou était injoignable après un rejeu, ou réponse inexploitable ; le dépôt est `FAILED`, rien n'est laissé ouvert).

### `GET /api/deposits/:id`
`200 Deposit` · `401` · `403 profile_incomplete` · `404 deposit_not_found`. Lecture seule : ne contacte pas SasPay.

### `POST /api/deposits/:id/refresh`
Corps vide. Lance `settleDeposit` (doc 08 § 7) si le dernier contrôle date de plus de 5 s, sinon renvoie l'état courant. `200 Deposit` · `401` · `403` · `404 deposit_not_found`. Aucune erreur SasPay n'est renvoyée au joueur : en cas de panne, `200` avec l'état inchangé. Sur un dépôt `checkout` sans paiement, il consulte la session (doc 08 § 9).

### `POST /api/deposits/:id/confirm-otp`
Corps `{ "otp": "123456" }` (4 à 8 chiffres). Réseaux `after_push` uniquement, dépôt `PENDING`.
`200 Deposit` (le code est accepté ; le crédit n'a lieu qu'après `/verify/`) · `404 deposit_not_found` · `409 otp_not_applicable` (réseau sans OTP après push, ou dépôt non `PENDING`) · `409 otp_attempts_exceeded` (3 essais) · `422 otp_confirmation_failed` (message générique de SasPay, sans détail) · `503 deposit_provider_unavailable`.

### `POST /api/webhooks/saspay`
Appelé par SasPay seulement : **aucune** session, **aucune** vérification d'`Origin` (seule exemption, doc 13 § 3). Le corps brut est JSON, au plus 16 Ko. Étapes et ordre exacts : doc 08 § 6.
- `200 { "received": true }` : accepté, doublon, ou événement sans effet.
- `401 webhook_signature_invalid` : en-tête absent ou mal formé, horodatage à plus de 300 s, signature fausse. Corps générique, **rien** n'est écrit ni mis en file.
- `413 payload_too_large` · `500` (mise en file impossible : SasPay réessaiera).

## 3 quinquies. Retraits (L5) — validé

Règles métier, états, relais : **doc 08 §§ 16 à 27**. Accès `withDb` → `requireSession` → `requireActive`. `no-store`, jamais d'`ETag`. Un retrait n'est visible que de son propriétaire (`404 withdrawal_not_found` identique à un id inconnu). **Aucune route n'accepte de bénéficiaire** (DF-23).

```jsonc
// WithdrawalOptions
{ "country": "BF", "currency": "XOF", "min": 2000, "max": 500000, "available": 12500,
  "beneficiaryMasked": "+226•••••456",     // numéro vérifié du compte, masqué
  "paused": false,                         // true : WITHDRAWALS_PAUSED, aucune nouvelle demande
  "networks": [ { "code": "orange_bf", "name": "Orange Money", "min": 2000, "max": 500000,
                  "feeEstimate": { "percent": 1.8, "min": 0, "cap": 5000 } } ] }   // estimation « environ » (doc 08 § 17) ; null si inconnue

// Withdrawal — montants en entiers XOF
{ "id": "…uuid…", "network": "orange_bf", "amount": 5000, "beneficiaryMasked": "+226•••••456",
  "status": "PENDING",   // HELD | APPROVED | SENDING | PENDING | UNKNOWN | PAID | FAILED | REJECTED | CANCELLED | REVIEW
  "phase": "sending",    // awaiting_approval | sending | paid | returned | review  (regroupe les états, § ci-dessous)
  "canCancel": false,    // true seulement en HELD
  "net": null, "fee": null,              // après PAID : ce que le bénéficiaire reçoit et les frais (entiers)
  "createdAt": "…", "paidAt": null }
```

- `phase` : `awaiting_approval` (`HELD`) · `sending` (`APPROVED`, `SENDING`, `PENDING`, `UNKNOWN`) · `paid` (`PAID`) · `returned` (`FAILED`, `REJECTED`, `CANCELLED` : l'argent est revenu dans le solde) · `review` (`REVIEW`). Le front ne lit que `phase` pour ses textes ; il n'expose **aucun motif** ni détail du relais.

### `GET /api/withdrawal/options`
`200 WithdrawalOptions` · `401` · `403 profile_incomplete`.

### `POST /api/withdrawals/otp`
Corps (`v.strictObject`) : `{ "amount": 5000, "network": "orange_bf" }`. Valide (réseau proposé, plage, solde ≥ montant, plafonds du doc 08 § 16) puis envoie le code **au numéro vérifié du compte**. `200 { "challengeId": "…", "resendAvailableAt": "…", "expiresAt": "…" }` · `422 amount_out_of_range` / `network_unavailable` / `insufficient_funds` · `409 too_many_open_withdrawals` · `429 otp_resend_too_soon` / `otp_rate_limited` · `503 sms_unavailable` / `withdrawals_paused`. Un nouvel envoi remplace le défi précédent.

### `POST /api/withdrawals`
En-tête **obligatoire** `Idempotency-Key` (UUID). Corps : `{ "amount": 5000, "network": "orange_bf", "challengeId": "…", "code": "123456" }`.
`201 Withdrawal` (rejeu de la même clé et du même corps : `200` avec le même retrait) · `400 validation_failed` · `401` · `403 profile_incomplete` · `409 idempotency_conflict` / `too_many_open_withdrawals` · `422 otp_invalid` (avec les essais restants) / `otp_expired` / `amount_out_of_range` / `network_unavailable` / `insufficient_funds` · `429 otp_locked` / `rate_limited` · `503 withdrawals_paused`. Un code faux **ne crée rien**.

### `GET /api/withdrawals` · `GET /api/withdrawals/:id`
`200 { items: Withdrawal[], nextCursor }` (20 derniers, plus récents d'abord) · `200 Withdrawal` · `404 withdrawal_not_found`. Lecture seule : aucun appel au relais.

### `POST /api/withdrawals/:id/cancel`
Corps vide. Seulement `HELD` : libère l'argent, `200 Withdrawal` (`CANCELLED`). Autre état → `409 withdrawal_not_cancellable`. Rejeu sur un retrait déjà annulé → `200` (idempotent).

## 3 sexies. Jeux : Envol (L6) — validé

Règles : **doc 09** (socle) et **10/envol**. Aucune route n'accepte un identifiant de joueur, un résultat, un multiplicateur ni un horodatage du client.

### `GET /api/games/:slug/ws` (WebSocket)
Seulement pour un jeu `engine_type = crash`, `status = live`. Contrôles **avant** la mise à niveau : `Origin` = `APP_ORIGIN` (sinon `403 origin_forbidden`), session valide `ACTIVE` (`401` / `403 profile_incomplete`), jeu disponible (`409 game_unavailable`), `GAME_LIMITER` (`429 rate_limited`). Messages : doc 10/envol § 6 (schémas dans `packages/shared/src/games/protocol.ts`, `v: 1`).

### `GET /api/games/:slug/rounds?limit=20` · `GET /api/games/:slug/rounds/:id`
Publiques, **manches terminées seulement** (`ENDED`) ; sinon `404 round_not_found` (identique à un id inconnu). Aucune donnée de joueur.
```jsonc
// Round
{ "id": "…uuid…", "nonce": 1042, "commitment": "4773…dfef", "serverSeed": "0011…eeff",
  "resultM100": 133, "rtpBp": 9700, "capM100": 100000, "endedAt": "…" }
```
`200 { items: Round[] }` (20 maximum, plus récentes d'abord) · `200 Round` · `404 round_not_found`.

**Constaté à l'implémentation (L6).** Sans en-tête `Upgrade: websocket` : `400 validation_failed`. Jeu inconnu, masqué ou d'un autre moteur : `404 not_found` (même réponse, aucune fuite) ; jeu existant mais non `live` : `409 game_unavailable`. Les routes `rounds` répondent pour tout jeu `crash` non masqué (y compris en maintenance : la vérification publique reste possible) ; `limit` hors de 1 à 20 → `400 validation_failed`. Une fois la socket ouverte : session devenue invalide → fermeture `4001`, ouverture d'une 3ᵉ socket du même joueur → la plus ancienne est fermée en `4000` (au plus 2 par joueur), message invalide, > 1 Kio ou au-delà de 5 par seconde → `1008`. Limiteur dédié `GAME_LIMITER` (binding `GAME_LIMITER`, 1007).

Nouveaux codes d'erreur (§ 4) : `bet_out_of_range` (422), `round_closed` (409), `already_bet` (409), `too_late` (409), `game_unavailable` (409), `round_not_found` (404). Les erreurs de jeu en cours de partie voyagent dans les messages WebSocket (`bet_rejected`, `cashout_rejected`, `error`), avec les mêmes codes.

## 3 septies. Jeux instantanés : Pile ou Face, Dés Duel, La Roue, Chasse au trésor (L7) — ✅ validé le 12/12/2026

Règles : **doc 09 § 14** et fiches `10-jeux/<slug>.md`. Toutes ces routes : `no-store` (DF-32, **jamais** de cache, y compris sous `/api/games/…`), `X-Request-Id`, aucune donnée de solde. Les routes `/bets*` et `/api/seeds*` exigent une session `ACTIVE` (`401` / `403 profile_incomplete`) ; les écritures exigent l'`Origin` du site (`403 origin_forbidden`) et le limiteur `BET_LIMITER` (`429 rate_limited`). **Aucune route n'accepte** un identifiant de joueur, un résultat, un multiplicateur, un paiement ni un horodatage du client ; tout corps est un `v.strictObject`. Seuls les jeux `engine_type ∈ {coinflip, dice, wheel, mines}` répondent ici (autre moteur, jeu inconnu ou `hidden` : `404 not_found`, même réponse).

### `GET /api/games/:slug/rules` (publique)
Règles publiques et limites **effectives**, calculées par le serveur (le front n'en calcule aucune) :
```jsonc
{ "engineType": "wheel", "status": "live",
  "limits": { "minBet": 250, "maxBet": 500000, "maxPayout": 5000000 },   // maxBet = mise maximale effective (doc 09 § 14.4)
  "rtpBp": 9700,
  "rules": { … } }
// coinflip : { "winM100": 194 }              dice : { "winM100": 193, "tieM100": 100, "dice": 2, "faces": 6 }
// wheel    : { "segments": [1000, 50, …], "table": [ { "m100": 0, "count": 18, "probabilityBp": 3600 }, … ] }
// mines    : { "cells": 25, "columns": 5, "mineChoices": [1,3,5,10], "defaultMines": 3, "openTtlMs": 3600000,
//              "table": { "3": [110,125,144,167,195, …], … }, "maxBet": { "3": 500000, … } }
```
Un jeu en `maintenance` répond (statut visible) ; une config invalide → `409 game_unavailable`.

### `GET /api/seeds/current` · `PUT /api/seeds/client-seed` · `POST /api/seeds/rotate`
La paire de graines du joueur (doc 09 § 14.1). Crée la paire à la première lecture.
```jsonc
// GET → 200
{ "index": 3, "commitment": "4773…dfef", "clientSeed": "3fa9c1d27b40e865", "nextNonce": 12, "hasOpenBet": false }
// PUT { "clientSeed": "ma-graine" } → 200 (même forme) ; hors ^[A-Za-z0-9_-]{1,32}$ → 400 validation_failed
// POST rotate { "clientSeed"?: "…" } → 200
{ "revealed": { "index": 3, "serverSeed": "0011…eeff", "commitment": "4773…dfef", "clientSeed": "…", "bets": 11 },
  "current":  { "index": 4, "commitment": "…", "clientSeed": "…", "nextNonce": 1, "hasOpenBet": false } }
```
`POST rotate` : `409 seed_in_use` si une partie `mines` est ouverte. Idempotent par `Idempotency-Key` (un rejeu renvoie la même réponse sans nouvelle rotation). **La graine serveur de la paire active n'apparaît jamais** ; la graine révélée est celle de la paire précédente.

### `POST /api/games/:slug/bets` (Pile ou Face, Dés Duel, La Roue : règlement immédiat)
En-tête **obligatoire** `Idempotency-Key` (UUID = `client_ref`). Corps strict : `{ "stake": 1000 }` (Dés Duel, La Roue) · `{ "stake": 1000, "side": "pile" | "face" }` (Pile ou Face) · `{ "stake": 1000, "mines": 3 }` (Chasse au trésor : ouvre la partie, `201`). Entiers seulement. Réponses : `201` (neuf) · `200` (rejeu identique) · `409 idempotency_conflict` (même clé, contenu différent) · `422 bet_out_of_range` (`details: { min, max }` avec la mise maximale **effective**) · `422 insufficient_funds` · `409 game_unavailable` · `409 bet_in_progress` (partie ouverte) · `400 validation_failed`.
```jsonc
// Bet (jeu instantané terminé)
{ "id": "…", "game": "des-duel", "status": "WON" | "LOST", "stake": 1000, "payout": 1930 | null, "m100": 193,
  "params": { … }, "result": { … },              // forme propre au jeu (fiches § 4)
  "seed": { "index": 3, "commitment": "…", "clientSeed": "…", "nonce": 12 }, "createdAt": "…" }
```

### Chasse au trésor : `GET /api/games/:slug/bets/open` · `POST …/bets/:id/reveal` · `POST …/bets/:id/cashout`
- `GET …/bets/open` → `200 { "bet": OpenBet | null }`, `OpenBet = { id, status: "PLACED", stake, params: { mines }, state: { picks, currentM100, currentPayout, nextM100, canCashOut }, seed, createdAt }` — **aucune position de piège**.
- `POST …/reveal` `{ "cell": 7 }` → `200 OpenBet` (case sûre) ou `200 Bet` final (`LOST` avec `result.mines`/`hit`, ou `WON` si encaissement automatique : plafond ou toutes cases sûres).
- `POST …/cashout` (corps `{}`) → `200 Bet` final (`WON`). Erreurs : `404 bet_not_found` (inconnu ou d'un autre joueur, même réponse), `409 bet_closed` (partie déjà terminée par un autre moyen), `409 cashout_unavailable` (aucune case révélée), `400 validation_failed` (case hors grille, non entière — constaté L7 : c'est un 400, comme partout).
- Idempotence : révéler une case déjà révélée renvoie l'état courant ; encaisser une partie déjà encaissée renvoie le même résultat.

### `GET /api/games/:slug/bets?limit=20`
Mes derniers paris **terminés** sur ce jeu, du plus récent au plus ancien (`limit` de 1 à 50, défaut 20 ; curseur facultatif comme § 3 ter) : `{ items: Bet[], nextCursor }`. Chaque élément porte `seed.revealedSeed` (la graine serveur **si et seulement si** sa paire est `REVEALED`, sinon `null`) et `config` (l'instantané du pari, pour la vérification). Seuls les paris du joueur de la session.

Nouveaux codes d'erreur (§ 4) : `bet_not_found` (404), `bet_closed` (409), `bet_in_progress` (409), `cashout_unavailable` (409), `seed_in_use` (409). Existants réutilisés : `bet_out_of_range`, `insufficient_funds`, `idempotency_conflict`, `game_unavailable`, `validation_failed`, `origin_forbidden`, `rate_limited`.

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
| `amount_out_of_range` | 422 | « Le montant doit être compris entre {min} et {max} FCFA. » *(L4 ; `details: { min, max }`)* |
| `network_unavailable` | 422 | « Ce moyen de paiement n'est pas disponible. » *(L4)* |
| `prepayment_otp_required` | 422 | « Saisissez le code de paiement de votre opérateur. » *(L4)* |
| `deposit_rejected` | 422 | « Le paiement a été refusé. Vérifiez votre numéro et réessayez. » *(L4)* |
| `deposit_provider_unavailable` | 503 | « Le paiement est indisponible pour le moment. Réessayez. » *(L4)* |
| `too_many_open_deposits` | 409 | « Vous avez déjà des dépôts en attente. Attendez leur résultat. » *(L4)* |
| `deposit_not_found` | 404 | « Dépôt introuvable. » *(L4)* |
| `otp_not_applicable` | 409 | « Aucun code n'est attendu pour ce dépôt. » *(L4)* |
| `otp_attempts_exceeded` | 409 | « Trop d'essais pour ce dépôt. Faites un nouveau dépôt. » *(L4)* |
| `otp_confirmation_failed` | 422 | « Code incorrect ou expiré. » *(L4)* |
| `too_many_open_withdrawals` | 409 | « Vous avez déjà des retraits en cours. Attendez leur résultat. » *(L5)* |
| `withdrawal_not_found` | 404 | « Retrait introuvable. » *(L5)* |
| `withdrawal_not_cancellable` | 409 | « Ce retrait ne peut plus être annulé. » *(L5)* |
| `withdrawals_paused` | 503 | « Les retraits sont momentanément suspendus. Réessayez plus tard. » *(L5)* |
| `bet_out_of_range` | 422 | « La mise doit être comprise entre {min} et {max} FCFA. » *(L6 ; `details: { min, max }`)* |
| `round_closed` | 409 | « Les mises sont fermées pour cette manche. » *(L6)* |
| `already_bet` | 409 | « Vous avez déjà parié sur cette manche. » *(L6)* |
| `too_late` | 409 | « Trop tard : la fusée s'est envolée. » *(L6)* |
| `game_unavailable` | 409 | « Ce jeu est momentanément indisponible. » *(L6)* |
| `round_not_found` | 404 | « Manche introuvable. » *(L6)* |
| `bet_not_found` | 404 | « Partie introuvable. » *(L7)* |
| `bet_closed` | 409 | « Cette partie est terminée. » *(L7)* |
| `bet_in_progress` | 409 | « Vous avez une partie en cours dans ce jeu. Terminez-la d'abord. » *(L7)* |
| `cashout_unavailable` | 409 | « Révélez au moins une case avant d'encaisser. » *(L7)* |
| `seed_in_use` | 409 | « Terminez votre partie en cours avant de changer de graine. » *(L7)* |
| `webhook_signature_invalid` | 401 | « Requête non authentifiée. » *(L4 ; webhook seulement)* |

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

24. *(L4)* **Étant donné** un joueur du Burkina, **quand** `GET /api/deposit/options`, **alors** 200 avec `orange_bf` (`otp: before_payment`, `otpInstructions` non vide) et `moov_bf`, `min: 2000`, `max: 1000000`, `no-store` ; du Niger : `airtel_ne` seul et `notice: "airtel_only"` ; SasPay injoignable : `degraded: true` et le référentiel statique.
25. *(L4)* **Étant donné** `POST /api/deposits` valide (`moov_bf`, 5 000), **alors** `201`, `status: PENDING`, `nextAction: wait`, `expiresAt` à +1 h, `phoneMasked` ; **étant donné** la même `Idempotency-Key` et le même corps, **alors** `200` et le même `id` ; avec un corps différent, `409 idempotency_conflict` ; sans l'en-tête, `400`.
26. *(L4)* **Étant donné** 1 999, 1 000 001, `"5000"`, `5000.5`, `-1`, un champ inconnu, **alors** `400` ou `422 amount_out_of_range` ; **étant donné** `orange_bf` sans `otp`, **alors** `422 prepayment_otp_required` sans appel à SasPay ; un `otp` pour `moov_bf` → `400` ; un `phone` invalide, non mobile ou d'un autre pays → `422 phone_invalid` / `phone_not_mobile` sans appel à SasPay ; le numéro saisi (et non celui du compte) part dans la requête SasPay.
27. *(L4)* **Étant donné** un dépôt d'un autre joueur, un id inconnu ou `../x`, **alors** `GET`, `refresh`, `confirm-otp` → `404 deposit_not_found` identique ; sans session `401` ; `PENDING_PROFILE` → `403 profile_incomplete`.
28. *(L4)* **Étant donné** le webhook, **alors** les cas 2 et 3 du doc 08 § 12 : signature valide ×5 → un crédit ; signature fausse, en-tête manquant, horodatage à 301 s → `401` sans effet ; sans en-tête `Origin` la requête n'est **pas** refusée.
29. *(L4)* **Étant donné** chaque réponse du § 3 quater, **alors** elle satisfait les schémas partagés, ne contient que les champs documentés (ni `saspay_payment_id`, ni `request_hash`, ni numéro en clair, ni clé) et porte `X-Request-Id` et `no-store`.
30. *(L5)* **Étant donné** chaque réponse du § 3 quinquies, **alors** elle satisfait les schémas partagés, ne contient que les champs documentés (ni `saspay_payout_id`, ni `request_hash`, ni `reason`, ni `anomaly`, ni numéro en clair) et porte `X-Request-Id` et `no-store`.
31. *(L5)* **Étant donné** un corps de `POST /api/withdrawals` ou `/otp` contenant `phone`, `beneficiary`, `msisdn` ou tout champ inconnu, **alors** `400 validation_failed` (aucun bénéficiaire n'est acceptable).
32. *(L6)* **Étant donné** une ouverture de WebSocket avec une `Origin` étrangère, sans session, pour un jeu non `live` ou non `crash`, **alors** `403` / `401` / `409` sans mise à niveau ; une manche non terminée ou inconnue → `404 round_not_found` identique ; les réponses du § 3 sexies satisfont les schémas partagés et ne contiennent ni graine d'une manche en cours ni donnée de joueur.
33. *(L7)* **Étant donné** chaque réponse du § 3 septies, **alors** elle satisfait les schémas partagés, ne contient que les champs documentés (ni graine serveur d'une paire active, ni position de piège d'une partie ouverte, ni `seed_id`, ni `key_version`, ni solde, ni donnée d'un autre joueur) et porte `X-Request-Id` et `no-store`, y compris `GET /api/games/:slug/rules` et `…/bets*`.
34. *(L7)* **Étant donné** `POST …/bets` sans `Idempotency-Key`, avec une clé non UUID, un champ inconnu (`playerId`, `result`, `payout`, `m100`, `nonce`, `seed`), une mise `"1000"`, `1000.5`, `-1`, `0`, ou un `side`/`mines` invalide, **alors** `400 validation_failed` (la liste des champs, jamais la valeur reçue), aucune écriture, nonce inchangé ; sans session `401` ; sans `Origin` du site `403 origin_forbidden`.
35. *(L7)* **Étant donné** un jeu `crash`, inconnu, `hidden` ou `../x` sur `/rules`, `/bets*`, **alors** `404 not_found` identique ; un jeu non `live` → `409 game_unavailable` sur `POST …/bets` mais `200` sur `/rules`.
36. *(L7)* **Étant donné** deux joueurs, **alors** chacun ne lit que ses paris et sa paire ; un `:id` de partie de l'autre → `404 bet_not_found` identique à un id inconnu ; `GET /api/seeds/current` ne révèle jamais la graine active ; `POST /api/seeds/rotate` ne révèle que la précédente.

## 6. Interdits

- Ne jamais renvoyer le `code_hash`, l'`ip_hash`, le `token_hash` ni le jeton de session dans un corps JSON (le jeton ne passe que par `Set-Cookie`).
- Ne jamais renvoyer le numéro d'un autre utilisateur ni une réponse différente selon l'existence d'un compte (`otp/start`).
- Ne jamais mettre en cache une réponse de ce document, **sauf** `GET /api/games` et `GET /api/games/:slug` (§ 3 bis) et seulement quand elles réussissent.
- Ne jamais accepter un champ non déclaré dans un schéma (`v.strictObject`).
- *(L3)* Ne jamais accepter, dans une route de portefeuille, un identifiant d'utilisateur, de compte ou un montant venant du client pour **lire** un solde ; ne jamais renvoyer l'identifiant d'un compte du grand livre, les références internes (`ref_id`) ni la `note` d'un ajustement.
- *(L4)* Ne jamais renvoyer l'identifiant SasPay, le corps d'un webhook, un OTP de paiement, ni accepter un montant, un numéro ou un utilisateur autrement que par le corps validé de `POST /api/deposits` (le numéro est toujours celui du compte).
- *(L7)* Ne jamais accepter un résultat, un multiplicateur, un paiement, un nonce ou un identifiant de joueur venant du client ; ne jamais renvoyer la graine serveur d'une paire active ni la disposition d'une partie `mines` ouverte ; ne jamais mettre en cache `/rules` ni `/bets*` (la règle « catalogue seulement » du doc 11 § 5 s'applique : `NetworkOnly`).
