# 05 — Contrat d'API

> **Statut :** ✅ **validé par le porteur du projet le 6/12/2026** (délais OTP progressifs, 50/50 des thèmes) · **Périmètre actuel : routes de L0 et de L1.** Chaque lot **ajoute** ses routes ici avant de coder (L2 catalogue, L3 portefeuille, L4 dépôts…).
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

Les messages ne confirment jamais l'existence d'un compte et ne contiennent aucun détail technique.

## 5. Critères d'acceptation (→ tests de contrat)

1. **Étant donné** chaque route du § 1, **alors** la réponse porte `X-Request-Id`, `Cache-Control: no-store` et les en-têtes de sécurité du doc 13.
2. **Étant donné** un `POST` sans `Origin` ou avec une autre origine, **alors** `403 origin_forbidden` (y compris `otp/start`).
3. **Étant donné** un corps JSON invalide, trop gros (> 4 Ko) ou avec un champ inconnu, **alors** `400 validation_failed` sans détail technique.
4. **Étant donné** un `code` de 5 chiffres, de 7 chiffres ou non numérique, **alors** `400 validation_failed` et **aucun compteur d'essais** n'est consommé.
5. **Étant donné** un compte `PENDING_PROFILE`, **quand** `GET /api/me`, **alors** 200 ; toute route authentifiée hors `me`/`logout` (ex. future `/api/wallet`) → `403 profile_incomplete`.
6. **Étant donné** les 7 `exampleNational`, **quand** `otp/start`, **alors** 200 avec `phoneMasked` ne contenant jamais le numéro complet.
7. **Étant donné** `GET /api/auth/preselect` avec `cf.country=FR`, **alors** `BF` ; avec `SN`, `SN`.
8. **Étant donné** 21 appels en 60 s depuis la même IP sur `otp/start`, **alors** le 21ᵉ → `429 rate_limited`.
9. **Étant donné** chaque schéma de réponse du § 3, **alors** la réponse réelle le satisfait (test de contrat sur les schémas partagés).

## 6. Interdits

- Ne jamais renvoyer le `code_hash`, l'`ip_hash`, le `token_hash` ni le jeton de session dans un corps JSON (le jeton ne passe que par `Set-Cookie`).
- Ne jamais renvoyer le numéro d'un autre utilisateur ni une réponse différente selon l'existence d'un compte (`otp/start`).
- Ne jamais mettre en cache une réponse de ce document (aucune dérogation avant `GET /api/games`, L2).
- Ne jamais accepter un champ non déclaré dans un schéma (`v.strictObject`).
