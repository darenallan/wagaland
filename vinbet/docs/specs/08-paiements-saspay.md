# 08 — Paiements SasPay (partie dépôt)

> **Statut :** ✅ **validé par le porteur du projet le 7/12/2026** (les 10 décisions du § 14 ; D-1 et D-2 ont été modifiées par lui) · **L4 et L5 terminés en local + CI (7/12/2026), non validés en sandbox (I-10, I-11)** · **Lot :** L4 · **Prérequis :** docs 01 (DF-06, DF-07, DF-16, DF-30, DF-32), 03 § 4, 04 § 2 quater, 05 § 3 quater, 07, 11 § 2 quater, 13, 14 · **Partie retrait :** §§ 16 à 27 (L5, validée le 7/12/2026).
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

Voir **la partie retrait (L5), §§ 16 à 27, en fin de document** : relais Go, clé `PAYOUT`, `POST /payouts/initialize/` (IP whitelistée), machine d'état des retraits, step-up OTP, plafonds.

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

---

# Partie retrait (L5)

> **Statut :** ✅ **validé par le porteur du projet le 7/12/2026** (décisions W-1 à W-9 du § 26, sans modification) · **implémentation de L5 en cours** · **Lot :** L5 · **Prérequis :** docs 01 (DF-18, DF-21, DF-22, DF-23), 04 § 2 quinquies, 05 § 3 quinquies, 06 § 6 bis, 07 (écritures `withdrawal_*`), 11 § 2 quinquies, 13 § 7, 14 § 8.
> **Principe :** le joueur demande, **nous** bloquons l'argent, un **relais Go à IP fixe** (seul détenteur de la clé `PAYOUT`) paie, et **seul `GET /payouts/{id}/verify/` à `SUCCESS`** règle le retrait. Tant qu'on n'est pas **certain** qu'aucun payout n'existe, l'argent reste bloqué : **on ne libère jamais sur un doute** (§ 22).

## 16. Valeurs fixées (paramètres, pas du code en dur)

| Paramètre | Valeur proposée | Où |
|---|---|---|
| Retrait minimum | **2 000 XOF** (W-1) | `WITHDRAWAL_MIN_XOF`, `packages/shared/src/limits.ts` |
| Retrait maximum (par retrait) | **500 000 XOF** (W-1) | `WITHDRAWAL_MAX_XOF` |
| Total retiré par joueur et par jour (UTC) | **1 000 000 XOF** (W-1) | `WITHDRAWAL_MAX_PER_DAY_XOF` |
| Retraits ouverts par joueur (ni `PAID`, ni `FAILED`, ni `REJECTED`, ni `CANCELLED`) | **2 maximum** (W-1) | `WITHDRAWAL_MAX_OPEN` |
| Demandes de retrait par heure et par joueur | **5** | `WITHDRAWAL_MAX_PER_HOUR` |
| Auto-approbation (W-3) : montant ≤ | **50 000 XOF** ; cumul auto-approuvé sur 24 h ≤ **100 000 XOF** ; **jamais** pour le 1er retrait du joueur | variables du Worker `WITHDRAWAL_AUTO_APPROVE_MAX`, `WITHDRAWAL_AUTO_APPROVE_DAILY_MAX` (non secrètes, `wrangler.jsonc`) |
| Plafonds du relais (indépendants du Worker, DF-18) | par ordre `MAX_ORDER_AMOUNT = 500 000` ; par jour UTC `MAX_DAILY_AMOUNT = 20 000 000` (tous joueurs) | `/etc/vinbet/payout-relay.env` |
| Validité du code step-up | **5 min**, 5 essais (comme l'auth) | doc 06 § 6 bis |
| Validité d'un ordre signé | **120 s** (le Worker re-signe à chaque tentative) | § 21 |
| Appel SasPay par le relais | **20 s** (initialisation), **10 s** (vérification) | relais |
| Reprises d'un envoi incertain | file : 6 essais (10 s, 30 s, 2 min, 5 min, 10 min, 30 min) puis `UNKNOWN` ; reprises toutes les 30 min jusqu'à **24 h**, puis `REVIEW` | § 22 |
| Interrupteur d'urgence | variable `WITHDRAWALS_PAUSED=true` : plus de nouvelle demande (`503 withdrawals_paused`), les retraits déjà acceptés continuent (W-9) | `wrangler.jsonc` |

Montant : **entier XOF** (DF-06). La conversion en `"5000.00"` n'existe que dans l'adaptateur et le relais.

## 17. Qui paie quoi

- **Bénéficiaire = le seul numéro vérifié du compte** (DF-23) : jamais saisi, jamais modifiable ; copié dans `withdrawals.beneficiary_phone` à la demande (E.164). Le joueur choisit **son réseau** parmi ceux du pays (aucune déduction depuis le préfixe, doc 03) ; devise `XOF`, pays = pays du compte (SasPay refuse tout écart, `currency_country_mismatch`).
- **Frais (W-2) : `fee_charge_mode: "DEDUCTED"`** — les frais sont **retirés du montant versé** : le joueur est débité de `montant`, **reçoit `montant − frais`**. Le grand livre ne bouge que de `montant` (blocage puis règlement : aucun nouveau type d'écriture). L'écran affiche une **estimation** calculée depuis `payout.tiers` de `GET /pricing/my-rates/` (pourcentage, minimum, plafond ; libellée « environ »), puis les **frais réels** (`montant − net_amount`) après paiement.
- Plage effective par réseau : `[max(2 000, min des paliers payout), min(500 000, max des paliers payout)]`. Un réseau dont `payout.available` est faux, ou dont `payout.otp_required` est vrai (non géré en L5), n'est **pas proposé**.
- Réseaux proposés = intersection du référentiel (`countries.ts`), de `GET /networks/` (actif) et de `my-rates` (`payout.available`), mêmes caches que le dépôt (§ 3).

## 18. Machine d'état d'un retrait

États : `HELD` (argent bloqué, en attente d'approbation) · `APPROVED` (autorisé, à envoyer) · `SENDING` (ordre transmis au relais, réponse non encore certaine) · `PENDING` (SasPay a accepté le payout, on attend son résultat) · `UNKNOWN` (envoi incertain, argent toujours bloqué) · **`PAID`** (terminal) · **`FAILED`** (terminal : échec certain, argent rendu) · **`REJECTED`** (terminal : refus manuel, argent rendu) · **`CANCELLED`** (terminal : annulé par le joueur, argent rendu) · `REVIEW` (anomalie, résolue à la main puis par le back-office L8).

| De → Vers | Déclencheur | Effets (même transaction) |
|---|---|---|
| (création) → `HELD` | `POST /api/withdrawals` valide, code step-up accepté | ligne insérée, **`withdrawal_hold`** (`user_cash −A`, `user_withdraw_hold +A`), audit `withdrawal.requested` |
| `HELD` → `APPROVED` | règle d'auto-approbation (§ 20) satisfaite, **dans la même transaction que la création** ; ou approbation manuelle | `approval = 'auto'` ou `'manual'` + `approved_by`, audit `withdrawal.approved` |
| `HELD` → `REJECTED` / `CANCELLED` | refus manuel / annulation du joueur (seulement en `HELD`) | **`withdrawal_release`**, audit |
| `APPROVED` → `SENDING` | le consommateur de la file prend l'ordre | `attempts + 1` |
| `SENDING` → `PENDING` | le relais répond « accepté » + `payout_id` | `saspay_payout_id` |
| `SENDING` → `FAILED` | le relais répond **rejet définitif** (§ 22) | **`withdrawal_release`**, audit `withdrawal.failed` |
| `SENDING` → `UNKNOWN` | 6 essais sans réponse certaine | alerte |
| `UNKNOWN` → `PENDING` / `FAILED` | reprise de l'envoi (même `Idempotency-Key`) ou vérification | idem |
| `PENDING` → `PAID` | `/verify/` = `SUCCESS` | **`withdrawal_settle`** (`user_withdraw_hold −A`, `psp_clearing +A`), `net_amount`, `fee_amount`, audit `withdrawal.paid` |
| `PENDING` → `FAILED` | `/verify/` = `FAILED` | **`withdrawal_release`** |
| `SENDING` / `PENDING` / `UNKNOWN` → `REVIEW` | `UNKNOWN` > 24 h ; ou incohérence (devise, sens) | alerte ; **argent toujours bloqué** ; aucune écriture automatique |
| `FAILED` → `REVIEW` | rapprochement : SasPay `SUCCESS` alors que nous avons rendu l'argent | alerte ; correction par écriture d'ajustement manuelle (DF-30) |

Toute autre transition est **impossible** : un trigger `withdrawals_guard` (doc 04 § 2 quinquies) la refuse (colonnes immuables, états finaux figés, ni `DELETE` ni `TRUNCATE`). Le grand livre garantit en plus (invariant I6a, doc 07) : un seul blocage, au plus un règlement **ou** une libération.

**Écart de montant à `SUCCESS`.** L'argent est déjà parti : le retrait passe quand même à `PAID` (sinon le blocage resterait éternel), avec `anomaly` renseigné (`net_mismatch`, `currency_mismatch`, `direction_mismatch`, `decimal_amount`) + log `error` + alerte.

## 19. Création : step-up OTP puis blocage (W-5)

1. `GET /api/withdrawal/options` → réseaux, plage, solde disponible, numéro masqué, estimation des frais par réseau.
2. `POST /api/withdrawals/otp` `{ amount, network }` : après validation (réseau, plage, solde ≥ montant, plafonds), envoie un **code au numéro vérifié** (jamais saisi) ; le défi (`purpose = 'withdrawal'`) est **lié à l'intention** par `intent_hash = sha256("withdrawal|<network>|<amount>")`. Mêmes délais progressifs que l'auth, **comptés séparément** de la connexion (un joueur qui vient de se connecter peut retirer). Réponse : `challengeId`, `resendAvailableAt`.
3. `POST /api/withdrawals` `{ amount, network, challengeId, code }` + `Idempotency-Key` : **en une seule transaction** `FOR UPDATE` sur le joueur → rejeu idempotent éventuel → plafonds (§ 16) → solde → **vérification du code** (hash, essais, expiration, `intent_hash` identique, défi du joueur) → insertion `HELD` → `postEntry(withdrawalHoldEntry)` → décision d'approbation (§ 20) → audit. Un code faux consomme un essai et **ne crée rien**. Un code valable ne sert **qu'une fois** (le défi passe `VERIFIED`).
4. Après le `COMMIT`, si `APPROVED` : mise en file de l'ordre (`vinbet-payout-orders`), sinon rien (le cron du § 23 rattrape toute mise en file perdue : modèle « outbox »).

Aucune route n'accepte un bénéficiaire. Un compte qui n'est pas `ACTIVE` est refusé (`requireActive`).

## 20. Approbation (W-3, W-7)

**Auto-approbation** si **toutes** les conditions sont vraies : montant ≤ `WITHDRAWAL_AUTO_APPROVE_MAX` ; cumul (24 h glissantes) des retraits auto-approuvés du joueur + ce montant ≤ `WITHDRAWAL_AUTO_APPROVE_DAILY_MAX` ; le joueur a déjà un retrait `PAID`. Sinon `HELD` : approbation **manuelle**, sans back-office avant L8, par `tools/scripts/withdrawals.mjs` :

```bash
node tools/scripts/withdrawals.mjs list                         # retraits HELD (id, joueur, montant, réseau, âge)
node tools/scripts/withdrawals.mjs approve <id> --by <nom>      # HELD -> APPROVED (+ audit, nom de l'approbateur)
node tools/scripts/withdrawals.mjs reject  <id> --by <nom> --reason <texte court>   # HELD -> REJECTED + libération
```

Le script n'agit que par les fonctions du Worker/SQL contrôlé (transitions et écritures identiques à celles de l'API, jamais d'`UPDATE` libre), refuse hors `HELD`, et écrit `audit_log` avec `--by`. Un retrait `HELD` depuis plus de 72 h déclenche une alerte (`withdrawal.stale_held`). Le joueur peut **annuler** (`POST /api/withdrawals/:id/cancel`) tant qu'il est `HELD` (W-8).

> **Hors périmètre L5** (à décider avec la conformité, doc 15) : exigence de jeu minimal avant retrait (anti-blanchiment : ne pas retirer un dépôt non joué), seuil de vérification d'identité, « gel de 24 h après changement d'appareil » du doc 13 (aucun identifiant d'appareil avant L9 : remplacé par la règle « jamais d'auto-approbation du 1er retrait », W-6).

## 21. Protocole du relais (Go, `apps/payout-relay`)

Le relais n'écoute que `127.0.0.1:8080` ; le Worker l'atteint par Cloudflare Tunnel + Access (en-têtes `CF-Access-Client-Id/-Secret`, **en plus** de la signature : l'un ne remplace pas l'autre).

**Signature.** Corps JSON brut ; en-têtes `X-Order-Timestamp` (secondes Unix) et `X-Order-Signature` = hex(HMAC-SHA256(`PAYOUT_ORDER_HMAC_KEY`, `"{timestamp}.{corps brut}"`)). Le relais vérifie **avant tout** (comparaison en temps constant) ; tolérance **120 s** ; corps ≤ 4 Kio ; `Content-Type: application/json`. Vecteurs de test partagés TypeScript ↔ Go : `packages/shared/test-vectors/payout-order.json`.

| Route du relais | Corps (JSON) | Réponse |
|---|---|---|
| `POST /v1/payouts` | `{ orderId, country, network, msisdn, amount, currency:"XOF", issuedAt, expiresAt }` (`orderId` = `withdrawals.id`) | `200 { outcome: "accepted", payoutId }` · `200 { outcome: "rejected", code }` (rejet définitif) · `200 { outcome: "unknown" }` (incertain) · `401` signature/horodatage · `422` ordre invalide ou hors plafond · `503` relais en pause |
| `POST /v1/payouts/verify` | `{ payoutId }` | `200 { providerStatus, netAmount, requestedAmount, currency, flowDirection }` ou `200 { outcome: "unknown" }` |
| `GET /healthz` | — | `200` (déjà livré en L0) |

**Contrôles du relais avant d'appeler SasPay** (chacun testé) : signature ; horodatage ; `expiresAt` non dépassé et `expiresAt − issuedAt ≤ 10 min` ; `country` ∈ `ALLOWED_COUNTRIES` ; `network` appartient à ce pays (table fermée du relais, copie de `countries.ts` vérifiée par test) ; `amount` entier, `0 < amount ≤ MAX_ORDER_AMOUNT` ; total du jour UTC + `amount` ≤ `MAX_DAILY_AMOUNT` ; `msisdn` au format E.164 du pays ; `currency == "XOF"`.

**Journal local (défense en profondeur contre le double paiement).** Le relais tient un fichier `payouts.jsonl` (dans son `StateDirectory`, ajout seul, `fsync` avant chaque appel SasPay) : `{orderId, state: "sending"|"accepted"|"rejected", payoutId?}`. Un `orderId` déjà `accepted` ou `rejected` renvoie la **réponse enregistrée sans rappeler SasPay** ; un `orderId` resté `sending` (coupure en plein appel) est rejoué avec la **même `Idempotency-Key = orderId`**. Le total du jour est reconstruit depuis ce journal au démarrage.

**Appel SasPay.** `POST /payouts/initialize/` avec `Idempotency-Key: <orderId>`, `fee_charge_mode: "DEDUCTED"`, `recipient.msisdn`, `customer.phone`/`email` (`w-<orderId sans tirets>@<SASPAY_CUSTOMER_EMAIL_DOMAIN>`, voir § 28), `metadata: { withdrawal_id }`. Jamais de redirection suivie. Clé `PAYOUT` dans l'en-tête `Authorization` seulement ; journaux : numéros masqués, jamais de clé, de signature ni de corps.

## 22. Envoi, incertitude et vérification — la règle d'or

| Réponse de SasPay à l'initialisation | Décision du relais | Effet côté Worker |
|---|---|---|
| `201` + `id` | `accepted` | `PENDING` |
| `4xx` **définitif** (`422 invalid_method`, `invalid_customer`, `invalid_country`, `currency_country_mismatch`, et tout autre 4xx **sauf** ci-dessous) | `rejected` | `FAILED` + libération |
| `403 ip_not_whitelisted`, `403 payout_not_enabled`, `422 wallet_frozen`, `422 no_route_available`, `429`, `5xx` | `unknown` (**problème d'exploitation, pas de la demande**) | reprises ; alerte `payout.provider_blocked` ; argent bloqué |
| `409` (clé déjà vue), `401` | `unknown` + alerte (ne doit pas arriver : notre clé est stable ; `401` = clé `PAYOUT` à vérifier) | reprises |
| **le relais lui-même** répond `4xx`/`5xx` ou `3xx` (ordre refusé, signature, plafond, pause) | côté Worker : `unknown` (`relayRefused`) + alerte `payout.relay_refused` | reprises ; **jamais** de libération sur une réponse du relais autre que `{outcome:"rejected"}` |
| délai dépassé, coupure, réponse illisible | `unknown` | reprises |

**On ne libère l'argent que dans deux cas :** un rejet **définitif** de l'initialisation (aucun payout n'a été créé) ou un `/verify/` à `FAILED`. Dans tous les autres cas (incertitude), l'argent reste bloqué et on **rejoue le même `orderId`** : la clé d'idempotence fait que SasPay renvoie le payout d'origine au lieu d'en créer un second ; le journal du relais verrouille le reste. Au-delà de 24 h d'incertitude → `REVIEW` (la durée de rétention de l'idempotence côté SasPay n'est pas documentée : on ne s'y fie pas plus longtemps). `settleWithdrawal(id)` (comme `settleDeposit`) est **le seul endroit** qui règle ou libère : webhook, cron et file y passent tous, après `/verify/` via le relais.

**Pourquoi la vérification passe par le relais (W-4).** La clé du Worker est `PAYIN` ; la doc SasPay exige le scope `PAYOUT` ou `BOTH` pour toute route de `/payouts/…`, y compris `verify`. Donner une clé `BOTH` au Worker briserait DF-18. Le Worker demande donc la vérification au relais (`POST /v1/payouts/verify`, signé).

**Webhook.** Les `transaction.success|failed|cancelled` d'un payout arrivent sur `POST /api/webhooks/saspay` (même route, même signature, même file que le dépôt) : le consommateur cherche d'abord un dépôt, puis un retrait par `saspay_payout_id`, et appelle `settleWithdrawal`. **Le webhook n'est qu'un signal.**

## 23. Tâches planifiées

- `*/5 * * * *` : (a) mise en file des retraits `APPROVED` sans envoi récent (outbox) ; (b) vérification des `PENDING` de plus de 3 min ; (c) reprise des `SENDING`/`UNKNOWN` (toutes les 30 min) ; (d) bascule `UNKNOWN > 24 h → REVIEW` ; alertes `withdrawal.stale_held`.
- `0 3 * * *` : rapprochement quotidien — vérification (via le relais) de tous les retraits non finaux et des finaux des 48 dernières heures ; écart → `REVIEW` + alerte ; invariants I6a.

## 24. Faux SasPay et faux relais

- `tools/fake-saspay` gagne `POST /payouts/initialize/` (clé d'idempotence respectée : même clé + même corps = même réponse ; autre corps = `409`) et `GET /payouts/:id/verify/`. **Numéros magiques sur `recipient.msisdn`** : dernier chiffre `0` succès, `1` échec, `2` solde insuffisant (échec définitif), `9` en attente indéfinie. Pilotage `/_fake/*` : liste blanche d'IP (`ipWhitelisted(false)` → `403 ip_not_whitelisted`), `lostResponse` (le payout est créé mais la réponse est perdue : **le scénario du timeout**), pannes `500`/`429`, statut forcé, webhooks de payout signés.
- Local : le **vrai relais Go** n'est pas requis pour `npm run dev` ; `tools/fake-saspay` expose un **faux relais** (`/relay/v1/…`, même contrat § 21, mêmes vecteurs de signature) comme le prévoit le doc 14. Le relais Go est testé par ses propres tests (`httptest` + faux SasPay Go) et par les vecteurs partagés ; un test d'intégration Go lance le binaire contre le faux SasPay de Node en CI.

## 25. Critères d'acceptation (→ tests)

1. **Étant donné** 10 000 de solde, **quand** le joueur demande 5 000 avec un bon code, **alors** `HELD`/`APPROVED` selon § 20, `user_cash = 5 000`, `user_withdraw_hold = 5 000`, une seule écriture `withdrawal_hold`.
2. **Étant donné** un code faux, expiré, ou obtenu pour un autre montant/réseau, **alors** `422`, aucun retrait, aucune écriture ; 5 essais → défi verrouillé.
3. **Étant donné** la même `Idempotency-Key` rejouée (même corps) ×5 en parallèle, **alors** un seul retrait et un seul blocage ; autre corps → `409 idempotency_conflict`.
4. **Étant donné** un solde insuffisant, **alors** `422 insufficient_funds` ; **N retraits simultanés** sur un solde insuffisant → aucun solde négatif.
5. **Étant donné** un montant hors plage, un 3ᵉ retrait ouvert, un plafond journalier atteint, **alors** refus sans effet ; `WITHDRAWALS_PAUSED` → `503`.
6. **Étant donné** un retrait auto-approuvé, **quand** le relais accepte puis `/verify/` = `SUCCESS`, **alors** `PAID`, `withdrawal_settle` posté une fois, `user_withdraw_hold = 0`, `net_amount`/`fee_amount` enregistrés.
7. **Étant donné** `/verify/` = `FAILED` (numéro `…1`), **alors** `FAILED` et libération (`user_cash` restitué, une seule `withdrawal_release`).
8. **Timeout simulé** : le payout est créé chez SasPay mais la réponse est perdue ; **alors** `SENDING`/`UNKNOWN`, argent bloqué, la reprise **ne crée aucun second payout** (le faux SasPay en compte un) et le retrait finit `PAID`.
9. **Étant donné** un `403 ip_not_whitelisted`, **alors** aucune libération, alerte, retrait repris quand l'IP est autorisée.
10. **Étant donné** un ordre à signature fausse, à horodatage > 120 s, expiré, d'un pays ou d'un réseau incohérent, au-dessus du plafond d'ordre ou du plafond journalier, **alors** refus par le relais sans appel SasPay (tests Go).
11. **Étant donné** un `orderId` déjà `accepted` dans le journal du relais (même après redémarrage), **alors** réponse enregistrée, **zéro** appel SasPay.
12. **Étant donné** un webhook de payout ×5 ou forgé, **alors** un seul règlement / rien ; webhook jamais reçu → réglé par le cron via `/verify/`.
13. **Étant donné** un retrait `HELD`, **alors** pas d'envoi tant qu'il n'est pas approuvé ; `approve`/`reject` (script) écrivent l'audit avec le nom ; le joueur peut annuler un `HELD`, jamais un `PENDING`.
14. **Étant donné** `SUCCESS` avec montant net incohérent, **alors** `PAID` + `anomaly` + alerte (jamais de blocage éternel).
15. **Étant donné** le relais sur le VPS, **alors** un scan de ports externe ne trouve **aucun** port ouvert ; clé `PAYOUT` absente du Worker (test : aucune variable `SASPAY_PAYOUT_KEY` dans `env.ts`/`wrangler.jsonc`).
16. **Test sandbox de bout en bout** (le faux SasPay et le faux relais jouent le scénario en E2E : `retrait.spec.ts`) (clés I-11, VPS, IP whitelistée) : `…0` payé, `…1` échec libéré, `…9` en attente — **non validé en sandbox** tant qu'I-11 manque.
17. Aucun numéro en clair, code OTP, signature, clé ni corps dans les logs d'un parcours complet (Worker **et** relais).

## 26. Décisions à valider (retraits)

| N° | Proposition | Statut |
|---|---|---|
| W-1 | Limites : retrait **2 000 à 500 000 XOF** ; **1 000 000 XOF/jour** par joueur ; **2 retraits ouverts** ; 5 demandes/h. (La borne haute suit le palier SasPay de 500 000.) | ✅ validée le 7/12/2026 |
| W-2 | **Frais payés par le joueur** (`DEDUCTED` : il reçoit `montant − frais`) ; estimation « environ » avant, frais réels après. Variante : VinBet absorbe les frais (`ADD_ON`) — demande une écriture comptable de plus. | ✅ validée le 7/12/2026 |
| W-3 | Auto-approbation si ≤ **50 000 XOF**, cumul 24 h ≤ **100 000 XOF**, **et** le joueur a déjà un retrait payé ; sinon approbation manuelle. Seuils en variables du Worker. | ✅ validée le 7/12/2026 |
| W-4 | La vérification d'un payout passe **par le relais** (la clé du Worker n'a pas le scope `PAYOUT`) — précise le doc 17 (« `/payouts/{id}/verify/` côté Worker »). | ✅ validée le 7/12/2026 |
| W-5 | Step-up : **un seul appel de création** qui vérifie le code, avec un code lié au montant et au réseau (affine le « jeton à usage unique » du doc 06 § 6 bis). | ✅ validée le 7/12/2026 |
| W-6 | « Gel 24 h après changement d'appareil » (doc 13) **reporté** (aucun identifiant d'appareil avant L9), remplacé par « jamais d'auto-approbation du 1er retrait ». Exigence de jeu minimal avant retrait : à décider avec la conformité. | ✅ validée le 7/12/2026 |
| W-7 | Approbation manuelle par script (`tools/scripts/withdrawals.mjs`) avec nom de l'approbateur dans l'audit, jusqu'au back-office L8. | ✅ validée le 7/12/2026 |
| W-8 | Le joueur peut **annuler** un retrait tant qu'il n'est pas approuvé (`HELD`). | ✅ validée le 7/12/2026 |
| W-9 | Interrupteur d'urgence `WITHDRAWALS_PAUSED` (pas de nouvelle demande, l'existant continue). | ✅ validée le 7/12/2026 |

## 27. Interdits (retraits)

- Ne jamais libérer ni régler sans la certitude du § 22 ; ne jamais décider sur le contenu d'un webhook ; ne jamais appeler le relais ou SasPay dans une transaction SQL ; ne jamais écrire dans `ledger_*` hors `postEntry()`.
- Ne jamais accepter un bénéficiaire venant du client ; ne jamais payer sans code step-up valable lié au montant et au réseau.
- Le Worker ne détient **jamais** la clé `PAYOUT` ; le relais n'écoute **jamais** hors `127.0.0.1` et n'expose aucun port public.
- Ne jamais rejouer un ordre avec une autre `Idempotency-Key` que `withdrawals.id` ; ne jamais créer de second payout pour un même retrait.
- Ne jamais stocker ni journaliser : code OTP, signature, clés, corps d'ordre, numéro en clair.

## 28. Constaté à l'implémentation (L5, 7/12/2026)

Écarts et précisions par rapport au texte validé ci-dessus ; le comportement décrit ici est celui du code.

- **Réponse d'acceptation du relais** : `{ outcome: "accepted", payoutId }` sans `providerStatus` (le Worker n'en a pas besoin : l'état réel vient de `/verify/`).
- **E-mail du client SasPay** : `w-<orderId sans tirets>@<SASPAY_CUSTOMER_EMAIL_DOMAIN>` (domaine du relais, variable d'environnement), jamais une donnée du joueur.
- **Réponses du relais autres que `accepted`/`rejected`/`unknown`** (4xx, 5xx, 3xx, corps illisible, signature refusée, plafond journalier du relais `422 invalid_order`/`daily_cap`, relais en pause) : toujours traitées comme **incertaines** (`unknown`), argent bloqué, alerte `payout.relay_refused`. Seul `{ outcome: "rejected" }` libère les fonds.
- **Plafond journalier du joueur** (1 000 000 XOF/jour UTC) : refusé à la demande par `422 amount_out_of_range` avec `details: { min, max: <reste du jour>, daily: true }` (pas de code d'erreur dédié).
- **Options de retrait** : intersection du référentiel pays/réseaux (doc 03), des réseaux disponibles du joueur et du bloc `payout` de `my-rates` ; un réseau dont le payout exige un code (`otp_required`) est exclu. Si SasPay est injoignable, repli **statique** sur le référentiel (plage W-1, `feeEstimate: null`) plutôt qu'une erreur : le retrait reste possible, l'estimation des frais disparaît.
- **Envoi sans file** : quand le Worker n'a pas la liaison `PAYOUT_QUEUE`, le cron des 5 minutes envoie l'ordre en ligne (cas local sans file) ; sinon le cron ne fait que la mise en file (outbox). Le consommateur reprend après 10 s, 30 s, 2 min, 5 min, 10 min, 30 min puis passe le retrait en `UNKNOWN`.
- **`REVIEW` pour incertitude prolongée** : la durée de 24 h se mesure depuis `approved_at` (cause `stuck_unknown`).
- **Anomalies à `SUCCESS`** : le retrait passe quand même à `PAID`, avec `net = montant` et `fee = 0` si le montant net renvoyé n'est pas fiable (`anomaly` renseigné, alerte `withdrawal.anomaly`).
- **Défis du step-up** : un défi `purpose = 'withdrawal'` référencé par un retrait n'est **jamais purgé** (ni par `jobs/purge.ts`, ni par les routes `_dev`) ; un code faux persiste l'essai (compteur) et l'erreur est renvoyée **après** le `COMMIT` de cette écriture.
- **Alertes (logs `error`)** : `payout.provider_blocked`, `payout.relay_refused`, `payout.unknown_status`, `payout.bad_message`, `withdrawal.unknown`, `withdrawal.review`, `withdrawal.anomaly`, `withdrawal.mismatch`, `withdrawal.stale_held`, `withdrawal.enqueue_failed`, `withdrawal.otp_sms_failed`, `withdrawal.relay_config_invalid`, `withdrawal.cron_*_failed`, `withdrawal.matching_failed`.
- **Faux SasPay** : le payout est identifié par sa clé d'idempotence ; le chiffre magique `2` du numéro bénéficiaire fournit le rejet définitif à l'initialisation (aucun payout créé), `1` un `FAILED`, `9` l'attente indéfinie. Le faux relais (`tools/fake-saspay/src/relay.ts`, sous `/relay`) a les mêmes règles de classification que le relais Go.
- **Ce qui n'est PAS validé** : le scan de ports du VPS (critère de sortie « aucun port public »), le test sandbox de bout en bout et le parcours réel avec IP déclarée chez SasPay dépendent de l'infrastructure (I-11 : clé `PAYOUT` sandbox, VPS, IP).
