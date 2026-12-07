# 08 — Paiements SasPay (partie dépôt)

> **Statut :** ✅ **validé par le porteur du projet le 7/12/2026** (les 10 décisions du § 14 ; D-1 et D-2 ont été modifiées par lui) · **implémentation de L4 en cours** · **Lot :** L4 · **Prérequis :** docs 01 (DF-06, DF-07, DF-16, DF-30, DF-32), 03 § 4, 04 § 2 quater, 05 § 3 quater, 07, 11 § 2 quater, 13, 14 · **Partie retrait :** rédigée avant L5 (§ 13).
> **Principe :** SasPay encaisse, **nous** créditons. Aucun crédit sans `GET /payments/{id}/verify/` à `SUCCESS` ; un webhook n'est qu'un signal pour aller vérifier. Un dépôt est une **intention** (`deposits`) avec une machine d'état stricte ; le crédit et le changement d'état partent dans **la même transaction** (`postEntry`, doc 07).
> **Source des faits SasPay :** copie locale `docs/vendor/saspay/` (OpenAPI + pages, voir son `README.md` pour les incohérences connues). Si quelque chose y manque : demander, ne rien inventer.

## 1. Valeurs fixées (paramètres, pas du code en dur)

| Paramètre | Valeur | Où |
|---|---|---|
| Dépôt minimum | **2 000 XOF** | `DEPOSIT_MIN_XOF` dans `packages/shared/src/limits.ts` |
| Dépôt maximum (par dépôt) | **1 000 000 XOF** | `DEPOSIT_MAX_XOF`, même fichier |
| Plafond cumulé (jour, mois) | **aucun en L4** — à décider avec la conformité (doc 15) | — |
| Durée d'attente d'un dépôt `PENDING` avant `EXPIRED` | **1 h** | `DEPOSIT_PENDING_TTL_MIN = 60` |
| Un `EXPIRED` reste revérifié | **7 jours** (toutes les 30 min les 24 premières heures, puis au rapprochement quotidien) | § 8 |
| Dépôts ouverts par joueur (`INITIATING` + `PENDING`) | **3 maximum** | § 4 |
| Création de dépôts | **10 par heure et par joueur** (voir D-5) ; **5 par heure et par numéro débité**, tous joueurs confondus | § 4 |
| Délai d'un appel SasPay | **10 s** (création), **8 s** (lecture) | `providers/saspay` |
| Cache `networks` + `my-rates` | **1 h**, repli sur la dernière réponse connue jusqu'à 24 h | § 3 |
| Webhook : tolérance d'horloge | **300 s** (doc 13) | § 6 |

Le montant d'un dépôt est un **entier XOF** (DF-06). La conversion en `"2500.00"` n'existe que dans l'adaptateur (§ 5) ; au retour, toute valeur avec une partie décimale non nulle est une **anomalie** (`REVIEW`, § 7).

**Plage effective par réseau** : `[max(2 000, plus petit min des paliers), min(1 000 000, plus grand max des paliers)]`, d'après `payin.tiers` de `GET /pricing/my-rates/` (ex. Orange CI : paliers jusqu'à 500 000 → plafonné à 500 000 pour ce réseau). Un montant hors plage → `422 amount_out_of_range` avec `details: { min, max }`.

## 2. Qui paie quoi

- Le joueur **saisit le numéro à débiter** dans le formulaire (décision D-1 modifiée) : le champ est **pré-rempli** avec le numéro de son compte et reste modifiable. Il doit être un **mobile valide du pays du compte** (`phone.ts`, doc 03 : mêmes règles que l'inscription, mêmes erreurs `phone_invalid` / `phone_not_mobile`) ; un numéro d'un autre pays est refusé (les réseaux proposés sont ceux du pays du compte). Il choisit **lui-même** son réseau (aucune déduction depuis le préfixe, doc 03). **Conséquence anti-abus** : n'importe qui peut ainsi viser un numéro tiers ; on limite donc aussi **5 dépôts par heure et par numéro débité** (tous joueurs confondus), en plus des limites par joueur du § 4. Le retrait, lui, reste vers le seul numéro vérifié du compte (DF-23).
- Frais : on demande `fee_charge_mode: "ADD_ON"` — le joueur paie `montant + frais`, **nous recevons exactement `montant`** et créditons `montant`. SasPay n'applique ce champ que si l'option `ALLOW_CLIENT_OVERRIDE` est active chez eux, sinon c'est la configuration du compte marchand : on ne le suppose pas, **on le vérifie** au retour (`net_amount` doit égaler `montant`, sinon `REVIEW`, § 7). Les frais exacts payés (`debited_amount − requested_amount`) sont enregistrés.
- **Pas d'estimation des frais** (décision D-2 modifiée) : la page de paiement de SasPay / de l'opérateur affiche les frais ajoutés avant validation. Notre écran dit seulement « Des frais de l'opérateur peuvent s'ajouter » et rappelle « Vous recevrez {montant} FCFA ». Les frais réellement payés (`debited_amount − amount`) sont enregistrés et montrés **après** le crédit. Les paliers de `my-rates` ne servent qu'à calculer la plage du § 1, jamais à afficher un tarif.

## 3. Réseaux proposés (`GET /api/deposit/options`)

1. Réseaux du **pays du compte** dans le référentiel (`countries.ts`, doc 03 § 4), **∩** `GET /networks/` (`is_active: true`), **∩** `GET /pricing/my-rates/` avec `payin.available = true` et au moins un palier. SasPay filtre sur `country_code` de la réponse (aucun filtre `?country=`) ; `GET /networks/` est paginé (`page_size=100`, toutes les pages).
2. Mémoire de 1 h **par isolat** avec une seule requête en vol (pas de rafale vers SasPay : 300 req/min pour tout le compte). Si SasPay est injoignable : dernière réponse connue (≤ 24 h) ; sinon **le référentiel statique** avec `degraded: true` ; l'erreur éventuelle remonte à la création (`503 deposit_provider_unavailable`).
3. Chaque réseau porte : `code`, `name`, `otp` (`none | before_payment | after_push`, venant du **référentiel**), `otpInstructions` (texte de `my-rates`, **uniquement** pour `before_payment` ; texte brut, jamais interprété comme HTML), `min`, `max`.
4. **Niger (DF-07)** : seul `airtel_ne` ; la réponse porte `notice: "airtel_only"` et le front affiche « Seuls les comptes Airtel Money sont pris en charge au Niger pour le moment. » (`fr.ts`). Aucun blocage fondé sur le préfixe.
5. `checkoutFallback: true` quand la liste est vide ou `degraded` : la caisse propose alors « Payer sur la page sécurisée » (§ 9).

## 4. Machine d'état d'un dépôt

États : `INITIATING` (ligne créée, appel SasPay en cours) · `PENDING` (SasPay a accepté, on attend le joueur) · `CREDITED` (**terminal**) · `FAILED` (**terminal**) · `EXPIRED` · `REVIEW` (anomalie, résolue par le back-office L8 ; aucune route L4 n'en sort).

| De → Vers | Déclencheur | Effets (même transaction) |
|---|---|---|
| (création) → `INITIATING` | `POST /api/deposits` valide | ligne insérée, audit `deposit.created` |
| `INITIATING` → `PENDING` | SasPay répond 2xx (ou rejeu idempotent) | `saspay_payment_id`, `redirect_url` éventuelle, `expires_at = now() + TTL` |
| `INITIATING` → `FAILED` | rejet définitif de SasPay (422/4xx : `failure_code = initiation_failed`) ; ou > 10 min sans réponse exploitable (`initiation_timeout`) | audit `deposit.failed` |
| `PENDING` → `CREDITED` | `/verify/` = `SUCCESS` **et** contrôles du § 7 | `postEntry(depositEntry)`, `credited_at`, `ledger_entry_id`, `debited_amount`, `fee_amount`, audit `deposit.credited` |
| `PENDING` → `FAILED` | `/verify/` = `FAILED` ou `CANCELLED` (`provider_failed` / `provider_cancelled`) | audit `deposit.failed` |
| `PENDING` → `EXPIRED` | `now() > expires_at` et `/verify/` toujours `PENDING` | audit `deposit.expired` |
| `PENDING` / `EXPIRED` → `REVIEW` | `/verify/` = `SUCCESS` mais contrôle du § 7 en échec | audit `deposit.review`, log `error` + alerte |
| `EXPIRED` → `CREDITED` | `/verify/` = `SUCCESS` tardif (≤ 7 jours) | idem `CREDITED` |
| `FAILED` → `REVIEW` | rapprochement quotidien : SasPay `SUCCESS` alors que nous avons `FAILED` | alerte ; **jamais** de crédit automatique |

Toute autre transition est **impossible** : un trigger `deposits_guard` (doc 04 § 2 quater) la refuse (colonnes immuables : `id`, `user_id`, `amount`, `network`, `method`, `created_at` ; `DELETE`/`TRUNCATE` interdits ; `CREDITED` et `FAILED` ne changent plus, sauf `FAILED → REVIEW`).

**Règles d'ouverture.** `POST /api/deposits` verrouille la ligne `users` du joueur (`FOR UPDATE`) puis compte ses dépôts ouverts (> 3 → `409 too_many_open_deposits`) et ceux de l'heure (> 10 → `429 rate_limited`), puis compte les dépôts de l'heure **du même numéro débité** (> 5 → `429 rate_limited`) : deux requêtes simultanées ne dépassent pas la limite. Le joueur envoie un en-tête **`Idempotency-Key`** (UUID généré à l'affichage du formulaire) ; `UNIQUE (user_id, client_key)` : un double clic rejoue le même dépôt (même corps → même réponse ; corps différent → `409 idempotency_conflict`).

## 5. Adaptateur `providers/saspay` (`apps/api/src/providers/saspay/`)

Interface `SaspayClient` (le reste du code ne connaît **que** cette interface et des entiers XOF) :

| Méthode | Appel SasPay | Notes |
|---|---|---|
| `listNetworks()` | `GET /networks/` (toutes les pages) | |
| `getMyRates()` | `GET /pricing/my-rates/` | `otp_required`, `otp_instructions`, `tiers` |
| `initPayment(input)` | `POST /payments/softpay/` | `Idempotency-Key = deposits.id` ; corps du § 5.1 |
| `verifyPayment(id)` | `GET /payments/{id}/verify/` | **seule source de vérité** du statut |
| `confirmOtp(id, otp)` | `POST /payments/{id}/confirm-otp/` | réseaux `after_push` |
| `createCheckoutSession(input)` | `POST /checkout-sessions/` | repli (§ 9) ; **pas** d'idempotence côté SasPay |
| `checkoutStatus(id)` | `GET /checkout-sessions/{id}/status/` | `status`, `transaction_id`, `transaction_status` |
| `listTransactions(range)` | `GET /transactions/?flow_direction=INBOUND&created_at__gte=…` | pagination par curseur, `page_size=200` |

- **Pas** de `retry` SasPay : un dépôt échoué se **recommence** par un nouveau dépôt (nouvel id, nouvelle clé).
- **Authentification** : `Authorization: Bearer ${SASPAY_PAYIN_KEY}`, depuis le Worker uniquement. **URL** : `SASPAY_BASE_URL` ; c'est elle (pas le préfixe `sk_test_`) qui sépare sandbox et live. Garde de démarrage : `APP_ENV=production` exige `https://api.saspay.me/api/v1`, `staging` exige `https://sandbox-api.saspay.me/api/v1`, `local` accepte le faux (`localhost:8788`) ou le sandbox ; sinon le Worker répond 500 et journalise `config.invalid` (sans la valeur).
- **Enveloppe** : l'adaptateur accepte la forme plate **et** `{ success, data, code }` / `{ success: false, error: { message, code }, code }` ; une erreur de validation `{ champ: [messages] }` est lue aussi. Tout est validé par un schéma Valibot **lâche** (champs inconnus ignorés) : un champ attendu absent ou un `status` inconnu → `ProviderError('invalid_response')`, **jamais** un crédit.
- **Montants** : `toSaspayAmount(2000) = "2000.00"` ; `fromSaspayAmount("2000.00") = 2000` ; `"2000.50"` → erreur (anomalie).
- **Erreurs** (type `ProviderError`, `kind`) : `rejected` (4xx métier : `invalid_method`, `prepayment_otp_missing`, `invalid_customer`, `no_route_available`…), `conflict` (409), `auth` (401/403 : alerte de configuration, le joueur voit un message générique), `rate_limited` (429), `unavailable` (5xx, délai dépassé, réseau), `invalid_response`. **À la création** : connexion impossible, `5xx` ou `429` → **un** rejeu immédiat avec la même clé, puis, si l'échec persiste, `FAILED initiation_failed` et `503 deposit_provider_unavailable` ; **délai dépassé** (résultat incertain : SasPay a peut-être traité) → le dépôt reste `INITIATING`, la réponse est `201` avec `nextAction: wait`, et le cron rejoue (§ 8). Sur une **lecture**, on réessaie plus tard.
- Pas de redirection suivie (`redirect: 'manual'` et toute réponse 3xx rejetée en `invalid_response` : `'error'` exige un drapeau de compatibilité workerd), pas d'URL autre que `SASPAY_BASE_URL`. Aucun corps de requête ou de réponse n'est journalisé ; les numéros sont masqués (`maskPhone`) ; `otp` n'apparaît **nulle part** (logs, audit, base).

### 5.1 Corps de `POST /payments/softpay/`

```json
{
  "amount": "5000.00", "currency": "XOF", "country": "BF", "network": "orange_bf",
  "description": "Dépôt VinBet",
  "customer": { "email": "u-<uuid sans tirets>@<domaine>", "first_name": "…", "last_name": "…", "phone": "+22670123456" },
  "fee_charge_mode": "ADD_ON",
  "return_url": "<APP_ORIGIN>/caisse/depot/<deposit id>",
  "otp": "…",
  "metadata": { "deposit_id": "<uuid>" }
}
```

- `customer.email` est **obligatoire** chez SasPay alors que VinBet n'a pas d'e-mail (DF-02) : adresse **technique** `u-<uuid>@${SASPAY_CUSTOMER_EMAIL_DOMAIN}` (jamais stockée, recalculée, déterministe). Domaine fourni par le porteur du projet le 7/12/2026 : **`vinvest.win`** (donc `u-<uuid>@vinvest.win`, variable `SASPAY_CUSTOMER_EMAIL_DOMAIN`, doc 14 § 10 I-14) ; en local et avec le faux SasPay : `vinbet.test`. VinBet n'envoie aucun e-mail à cette adresse ; si SasPay y envoie des reçus, ils partent vers des boîtes inexistantes (à surveiller au premier test sandbox).
- `phone` = **numéro débité saisi par le joueur** (`deposits.payer_phone`, E.164 ; le format béninois à 10 chiffres `+22901…` est celui attendu par SasPay). `first_name`/`last_name` = ceux du profil du compte (immuables après complétion).
- `otp` : **uniquement** pour `before_payment` (Orange BF et CI), jamais stocké. Sans lui sur ces réseaux → on refuse **avant** d'appeler SasPay (`422 prepayment_otp_required`).
- `return_url` : toujours envoyé (obligatoire seulement pour carte/crypto, que nous n'utilisons pas, mais utile aux réseaux à redirection).
- Même corps pour tout **rejeu** de la même clé : tout vient de la ligne `deposits` (dont `payer_phone`) et de `users` (nom), rien d'aléatoire (sinon `409` chez SasPay).

### 5.2 Trois façons dont SasPay peut répondre (le front gère toujours les trois)

| Réponse 2xx | Signification | `nextAction` renvoyé au front |
|---|---|---|
| `checkout_url` **vide** | push USSD/notification sur le téléphone du joueur | `confirm_otp` si le réseau est `after_push`, sinon `wait` |
| `checkout_url` **non vide** | **aucune** demande sur le téléphone : il faut rediriger le joueur | `redirect` (+ `redirectUrl`) |

Un même réseau peut basculer d'un mode à l'autre sans préavis (doc SasPay) : on décide **sur la réponse**, jamais sur le référentiel. `redirectUrl` n'est transmis au front que si c'est une URL `https:` (≤ 2 048 caractères, sans identifiants) ; en `APP_ENV=local`, `http://localhost:8788/…` (faux SasPay) est aussi accepté. Le virement `bank_transfer` (Nigeria) n'est pas pris en charge.

## 6. Webhook `POST /api/webhooks/saspay`

Ordre **invariant** (rien n'est mis en file avant la dernière étape) :

1. Lire le **corps brut** en texte (≤ 16 Ko, sinon `413`) — jamais une re-sérialisation.
2. En-têtes `X-Webhook-Signature` (hex minuscules, 64 caractères), `X-Webhook-Timestamp` (entier, secondes), `X-Webhook-Event` : absents ou mal formés → `401 webhook_signature_invalid`.
3. Âge : `|now − timestamp| > 300 s` → **401**.
4. Signature : `HMAC-SHA256(secret, "{timestamp}.{corps brut}")`, comparaison en **temps constant** ; secret = `SASPAY_WEBHOOK_SECRET`, puis `SASPAY_WEBHOOK_SECRET_PREVIOUS` s'il existe (rotation sans coupure). Échec → **401**, corps générique, log `webhook.rejected` avec la **raison** (`missing_header`, `stale`, `bad_signature`), jamais la signature.
5. JSON puis schéma lâche. `webhook.test` et tout événement hors `transaction.*` → `200 { received: true }`, rien en file. Les `settlement.*` (non stabilisés) ne servent pas aux dépôts.
6. Dédoublonnage : `INSERT INTO webhook_events (dedupe_key = '<event>:<data.id>', …) ON CONFLICT … DO UPDATE SET attempts = attempts + 1 RETURNING …`. Déjà en file (`enqueued_at` non nul) → `200` sans rien refaire ; sinon on envoie `{ v: 1, webhookEventId, saspayPaymentId, event }` dans `WEBHOOK_QUEUE`, puis `enqueued_at = now()`. **Échec de mise en file → `500`** (SasPay réessaie : immédiat, +30 s, +5 min, +30 min, +2 h).
7. Réponse `200 { "received": true }` en moins de 15 s (délai de SasPay).

Le **consommateur** (`vinbet-saspay-webhooks`, 10 essais puis `vinbet-dlq`) cherche le dépôt par `saspay_payment_id`, puis appelle `settleDeposit` (§ 7) : **le statut contenu dans le webhook est ignoré**. Dépôt introuvable (le webhook a pu arriver avant que la réponse du softpay soit enregistrée) : nouvel essai avec délai `10 s × tentative` ; au 5ᵉ essai, `outcome = 'unknown_payment'`, journal `warn`, message acquitté (ce n'est pas un de nos paiements, ou le rapprochement s'en chargera). Aucun corps de webhook n'est conservé : seulement `event`, `saspay_payment_id`, `body_sha256`, horodatages et `outcome`.

L'exemption CSRF de cette route est la seule (doc 13 § 3) ; elle a son propre limiteur (600 req/min par IP) et aucun cookie n'est lu ni posé.

## 7. `settleDeposit(depositId)` — le seul endroit où un dépôt change d'état après sa création

Appelé par le consommateur de webhooks, par `POST /api/deposits/:id/refresh`, par le cron de réconciliation et par le rapprochement quotidien. **Idempotent** et sûr en concurrence.

1. Lire le dépôt (sans verrou). `CREDITED`, `FAILED`, `REVIEW` ou `INITIATING` sans `saspay_payment_id` → rien à faire. `EXPIRED` depuis plus de 7 jours → rien à faire.
2. Appel réseau **hors transaction** : `verifyPayment(saspay_payment_id)` (dépôt « checkout » : `checkoutStatus` puis `verifyPayment(transaction_id)`).
3. `sql.begin` : `SELECT … FOR UPDATE` sur le dépôt, **relire l'état** (un autre acteur a pu conclure), puis appliquer le tableau :

| Réponse `/verify/` | Action |
|---|---|
| `SUCCESS` | **Contrôles** : `flow_direction = INBOUND`, `currency = XOF`, `id` identique, `requested_amount` **entier** égal à `deposits.amount`, `net_amount` entier égal à `deposits.amount`, `debited_amount ≥ net_amount`. Tous vrais → `postEntry(depositEntry(ctx, id, amount))` + `CREDITED` ; un seul faux → `REVIEW` (aucun crédit). |
| `PENDING` | `last_verified_at = now()` ; si `now() > expires_at` → `EXPIRED`. |
| `FAILED`, `CANCELLED` | `FAILED` (dépôt `PENDING`) ; sur un `EXPIRED`, aucun changement. |
| `status` inconnu | traité comme `PENDING` + log `error` `saspay.unknown_status` (jamais un crédit). |
| Erreur `unavailable`/`rate_limited` | aucun changement, réessai par le cron. `404` sur un identifiant que nous avons reçu : alerte `saspay.payment_not_found`. |

4. `postEntry` est idempotent (`deposit:<id>:credit`) : si l'écriture existe déjà, on rattache `ledger_entry_id` et on conclut `CREDITED` sans doubler. **Aucun appel réseau** dans la transaction. L'erreur `invalid_entry` annule tout (le dépôt reste `PENDING`, alerte).
5. Cadence : `settleDeposit` ne rappelle SasPay que si `last_verified_at` a plus de **5 s** (sauf appel du consommateur de webhook) ; sinon il renvoie l'état courant.

## 8. Tâches planifiées (`scheduled()`, doc 14 § 3)

| Cron | Tâche |
|---|---|
| `*/5 * * * *` | **Réconciliation** : (a) dépôts `PENDING` de plus de 3 min, vérifiés au plus tous les 3 min, 50 par passage, plus anciens d'abord ; (b) `PENDING` dont `expires_at` est passé → § 7 ; (c) dépôts `EXPIRED` de moins de 24 h, au plus toutes les 30 min ; (d) dépôts `INITIATING` de plus de 2 min : **rejeu** de `initPayment` avec la **même** clé (réponse d'origine renvoyée, ou `409` « en cours » → on réessaie au passage suivant) ; au-delà de 10 min, ou si le réseau exige un OTP préalable (non conservé, rejeu impossible) → `FAILED initiation_timeout` ; (e) dépôts « checkout » (§ 9). Journal `deposit.reconcile` (compteurs, jamais de numéro). |
| `0 * * * *` | Purge : `webhook_events` de plus de **90 jours**. |
| `0 3 * * *` | **Rapprochement quotidien** : lister les transactions SasPay `INBOUND` des 48 dernières heures (curseur, 200 par page) et comparer à `deposits` : (1) SasPay `SUCCESS` et dépôt `PENDING`/`EXPIRED` → `settleDeposit` (crédit par la voie normale) ; (2) SasPay `SUCCESS` sans dépôt chez nous (`orphan`) → log `error` + alerte, **aucun crédit** ; (3) dépôt `CREDITED` sans transaction `SUCCESS` ou montant différent → alerte `deposit.mismatch` ; (4) dépôt `FAILED` mais SasPay `SUCCESS` → `REVIEW`. Rapport `reconciliation.report` (comptes, écarts, somme créditée du jour). Puis `check:invariants` du grand livre (doc 07). |

## 9. Repli : checkout hébergé (`method = 'checkout'`)

Quand `checkoutFallback` est vrai (§ 3), `POST /api/deposits` sans `network` crée une session `POST /checkout-sessions/` : `amount` (`"5000.00"`), `currency`, `customer_email` (technique, § 5.1), `customer_name`, `return_url` (`/caisse/depot/<id>`), `expires_at = now() + TTL`, `metadata.deposit_id`, `country`. Le dépôt passe `PENDING` avec `provider_session_id` ; `nextAction = redirect` vers `checkout_url`. La session ne débite rien tant qu'elle n'est pas payée ; SasPay n'offre **pas** d'idempotence ici (un rejeu crée une seconde session sans conséquence financière).

Le webhook de ces paiements ne contient pas l'identifiant de session : le dépôt est donc réglé par **`checkoutStatus`** (au retour du joueur, au rafraîchissement et au cron `*/5`) : `transaction_id` renseigné → `saspay_payment_id` enregistré puis `/verify/` comme au § 7. Risque connu : la page hébergée peut proposer d'autres moyens (carte, crypto en USD) ; un paiement dont la devise n'est pas `XOF` ou dont le montant diffère part en `REVIEW`, sans crédit.

## 10. Faux SasPay (`tools/fake-saspay`, port 8788)

Serveur Node minimal qui imite **uniquement** le contrat documenté (jamais plus), démarré par `npm run dev`, par `npm test` (tests de contrat de l'adaptateur) et par l'E2E.

- **Routes** : celles du § 5 sous `/api/v1`, plus la page `GET /pay/:id` (simule la page hébergée : boutons qui terminent le paiement selon le dernier chiffre puis redirigent vers `return_url`). Authentification `Bearer sk_test_…` obligatoire (`401` sinon). Enveloppe : forme plate **ou** enveloppée, au choix par `FAKE_SASPAY_ENVELOPE=flat|wrapped` (l'adaptateur est testé sur les deux).
- **Numéros magiques** (dernier chiffre du numéro, comme le sandbox) : `…0` succès · `…1` échec · `…2` échec « solde insuffisant » · `…9` `PENDING` indéfiniment · autre chiffre : succès. Le statut est décidé au premier `verify`.
- **Réseaux** : `orange_bf`, `orange_ci` sans `otp` → `422 prepayment_otp_missing` ; `wizall_sn` reste `PENDING` jusqu'à `confirm-otp` avec le code `123456` (sinon `422 otp_confirmation_failed`) ; `wave_ci` et `wave_sn` répondent avec une `checkout_url` ; `airtel_ne` seul au Niger ; un réseau inconnu → `422 invalid_method`.
- **Idempotence** : même `Idempotency-Key` + même corps → réponse d'origine ; autre corps → `409` ; premier appel en cours → `409`.
- **Webhooks** : à chaque changement d'état, `POST` signé vers `FAKE_SASPAY_WEBHOOK_URL` (défaut `http://localhost:8787/api/webhooks/saspay`) avec `FAKE_SASPAY_WEBHOOK_SECRET`, mêmes en-têtes que SasPay.
- **Pilotage** (hors contrat SasPay, préfixe `/_fake/`) : `POST /_fake/webhook` (`{ paymentId, event, times, badSignature, timestampOffsetSec }` : doublons, mauvaise signature, horodatage périmé), `POST /_fake/silence` (ne plus envoyer de webhook), `POST /_fake/fail-next` (`timeout` | `500` | `429`), `POST /_fake/set-status`, `POST /_fake/reset`.

## 11. Scénarios de test (faux SasPay **et** sandbox)

| Scénario | Numéro | Attendu |
|---|---|---|
| Succès | `…0` | `PENDING` → `CREDITED`, solde +montant, une seule écriture |
| Échec | `…1` | `FAILED`, **aucun** crédit |
| Solde insuffisant (opérateur) | `…2` | `FAILED`, aucun crédit |
| En attente | `…9` | `PENDING`, puis `EXPIRED` après le TTL, aucun crédit |

Le sandbox exige les clés `sk_test_…` et le secret de webhook (**I-10**) : ces quatre scénarios sont écrits pour tourner contre les deux et marqués **« non validés en sandbox »** tant que I-10 n'est pas fourni (doc 18).

## 12. Critères d'acceptation (→ tests, doc 16 plus tard)

1. **Étant donné** un dépôt de 5 000 (`…0`) via le faux SasPay, **quand** le webhook `transaction.success` arrive puis le consommateur s'exécute, **alors** `CREDITED`, `user_cash` +5 000, `psp_clearing` −5 000, une écriture `deposit:<id>:credit`, audit `deposit.credited`.
2. **Étant donné** le **même** webhook valide envoyé **5 fois**, **alors** **un seul** crédit, une seule ligne `webhook_events`, une seule mise en file ; les 4 autres répondent `200`.
3. **Étant donné** une mauvaise signature, un en-tête manquant, ou un horodatage à 301 s d'écart (passé **ou** futur), **alors** `401`, **rien** en base ni en file, aucun log contenant la signature ; à 299 s, la requête passe.
4. **Étant donné** un webhook `transaction.success` pour un paiement que `/verify/` donne `PENDING` ou `FAILED`, **alors** **aucun crédit** (le webhook n'est qu'un signal).
5. **Étant donné** un webhook jamais reçu (`/_fake/silence`), **quand** le cron `*/5` passe (dépôt > 3 min), **alors** le dépôt est crédité par `/verify/`.
6. **Étant donné** `…1` et `…2`, **alors** `FAILED`, aucun crédit ; `…9`, **alors** `PENDING` puis `EXPIRED` après le TTL sans crédit ; **si** `/verify/` répond `SUCCESS` ensuite (≤ 7 jours), **alors** `CREDITED`.
7. **Étant donné** deux `settleDeposit` simultanés sur le même dépôt (10 exécutions parallèles), **alors** un seul crédit (verrou + clé d'idempotence).
8. **Étant donné** `/verify/` à `SUCCESS` avec `net_amount ≠ amount`, une devise ≠ `XOF`, un montant décimal ou `flow_direction = OUTBOUND`, **alors** `REVIEW`, aucun crédit, alerte.
9. **Étant donné** un montant de 1 999, 1 000 001, 0, négatif, décimal ou non numérique, **alors** `422 amount_out_of_range` / `400 validation_failed` ; 2 000 et 1 000 000 sont acceptés (hors plafond de palier du réseau).
10. **Étant donné** `orange_bf` ou `orange_ci` sans `otp`, **alors** `422 prepayment_otp_required` **sans appel à SasPay** ; avec `otp`, la requête SasPay le contient et il n'apparaît ni en base, ni dans les logs, ni dans l'audit.
11. **Étant donné** `wizall_sn`, **alors** `nextAction = confirm_otp` ; un mauvais code → `422 otp_confirmation_failed` (3 essais par dépôt, ensuite `409 otp_attempts_exceeded`) ; un bon code **ne crédite pas** lui-même : `settleDeposit` vérifie ensuite.
12. **Étant donné** `wave_ci` (réponse avec `checkout_url`), **alors** `nextAction = redirect` avec l'URL ; une URL `http:` ou `javascript:` hors local est refusée (`deposit_provider_unavailable`).
13. **Étant donné** une coupure après l'appel softpay (`fail-next timeout`), **quand** le cron rejoue avec la **même** `Idempotency-Key`, **alors** un seul paiement chez SasPay et un seul dépôt `PENDING`.
14. **Étant donné** une `Idempotency-Key` client rejouée (même corps), **alors** même dépôt et même réponse ; avec un corps différent, `409 idempotency_conflict`.
15. **Étant donné** un utilisateur du Niger, **alors** `GET /api/deposit/options` ne contient que `airtel_ne` et `notice = "airtel_only"` ; au Burkina, `orange_bf` et `moov_bf` ; `degraded = true` si SasPay est injoignable (liste statique).
16. **Étant donné** 3 dépôts ouverts, **alors** le 4ᵉ → `409 too_many_open_deposits` ; 11 créations en 1 h → `429`.
17. **Étant donné** le rapprochement quotidien avec un orphelin SasPay, un `CREDITED` sans contrepartie et un `FAILED` côté nous mais `SUCCESS` côté SasPay, **alors** respectivement alerte seule, alerte `deposit.mismatch`, `REVIEW` ; aucun crédit automatique dans ces trois cas.
18. **Étant donné** un utilisateur A, **alors** `GET /api/deposits/:id` d'un dépôt de B → `404 deposit_not_found` (identique à un id inconnu).
19. **Étant donné** un `UPDATE` direct illégal (`CREDITED → PENDING`, changement de `amount`, `DELETE`), **alors** le trigger `deposits_guard` le refuse.
20. **Étant donné** `check:invariants` après tous les scénarios, **alors** zéro écart ; en L4 (aucun retrait), la somme des dépôts `CREDITED` = −solde de `psp_clearing`.
21. **Étant donné** `APP_ENV=production` avec une URL sandbox (ou l'inverse), **alors** 500 `config.invalid` ; la clé n'apparaît dans aucun log, aucune réponse, aucun test snapshot.
22. **Étant donné** l'adaptateur et les deux formes d'enveloppe (plate, enveloppée), **alors** mêmes résultats ; un `status` inconnu → `PENDING` + log `error`.
23. **Étant donné** un numéro saisi invalide, non mobile ou d'un autre pays que le compte, **alors** `422 phone_invalid` / `phone_not_mobile` sans appel à SasPay ; un autre mobile valide du pays est accepté et c'est lui qui part dans `customer.phone` ; un 6ᵉ dépôt en 1 h vers le même numéro (même par un autre joueur) → `429`.

## 13. Retraits (partie à rédiger avant L5)

Hors périmètre de ce document pour L4 : relais Go, clé `PAYOUT`, `POST /payouts/initialize/` (IP whitelistée), machine d'état des retraits, step-up OTP, plafonds. Seront ajoutés ici (§ 13 à 20) avant le lot L5, et soumis à validation.

## 14. Décisions du porteur du projet

| N° | Décision | Statut |
|---|---|---|
| D-1 | **Le joueur saisit le numéro à débiter** (pré-rempli avec celui du compte, modifiable ; mobile valide du pays du compte). Garde-fou : 5 dépôts/heure par numéro débité. | ✅ validée le 7/12/2026 (modifiée : initialement « numéro du compte seul ») |
| D-2 | Frais en `ADD_ON` (le joueur paie les frais en plus, on crédite exactement le montant demandé). **Aucune estimation chez nous** : la page de paiement affiche les frais. | ✅ validée le 7/12/2026 (modifiée : initialement « frais estimés affichés ») |
| D-3 | E-mail technique `u-<uuid>@vinvest.win` ; application hébergée sur `vinbet.vinvest.win`. | ✅ domaine fourni le 7/12/2026 |
| D-4 | Attente maximale **1 h** puis `EXPIRED` (revérifié 7 jours) ; le doc 14 est aligné. | ✅ validée le 7/12/2026 |
| D-5 | Au plus **3 dépôts ouverts** à la fois et **10 créations de dépôt par heure** par joueur (une « création » = un appui sur « Payer » qui crée un dépôt, qu'il réussisse ou non) : freine l'envoi en rafale de demandes USSD et le *card testing*. | ✅ validée le 7/12/2026 |
| D-6 | Plage de montant de chaque réseau bornée par les paliers de SasPay. | ✅ validée le 7/12/2026 |
| D-7 | Aucun plafond cumulé (jour/mois) en L4. | ✅ validée le 7/12/2026 |
| D-8 | Pas de rejeu `retry` : un échec = un nouveau dépôt. | ✅ validée le 7/12/2026 |
| D-9 | Checkout hébergé en repli seulement, implémenté en dernier (peut glisser sans bloquer le lot). | ✅ validée le 7/12/2026 |
| D-10 | Rafraîchissement par le front toutes les 15 s tant que `PENDING` (au plus un appel SasPay par 5 s et par dépôt). | ✅ validée le 7/12/2026 |

## 15. Interdits

- Ne jamais créditer sans `GET /payments/{id}/verify/` à `SUCCESS` ; ne jamais utiliser le `status` ou les montants d'un webhook pour décider.
- Ne jamais appeler SasPay dans une transaction SQL ; ne jamais écrire dans `ledger_*` hors `postEntry()`.
- Ne jamais stocker ni journaliser : l'`otp` (avant ou après push), la signature, le secret de webhook, la clé API, le corps d'un webhook, un numéro en clair.
- Ne jamais déduire le réseau du préfixe du numéro ; ne jamais coder en dur les consignes USSD ni un nom de réseau hors `countries.ts`.
- Ne jamais inventer un endpoint, un champ ou un statut SasPay (voir `docs/vendor/saspay/`).
- Ne jamais passer un montant décimal ou flottant hors de l'adaptateur ; ne jamais faire confiance à une `checkout_url` non `https:` hors local.
- Ne jamais mettre la clé `PAYOUT` dans le Worker, ni la clé `PAYIN` dans le relais.
- Ne jamais réutiliser une `Idempotency-Key` SasPay pour une autre intention (clé = `deposits.id`).
