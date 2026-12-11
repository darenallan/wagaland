# 13 — Sécurité : exigences vérifiables

> **Statut :** ✅ **validé par le porteur du projet le 6/12/2026** (délais OTP progressifs, 50/50 des thèmes) · **Lots :** base en L1, enrichi à chaque lot (L4/L5 paiements, L8 admin, L9 revue finale). **L7 : § V4 sexies ⏳ soumis le 11/12/2026, en attente de validation.**
> **Principe :** chaque ligne est **testable**. `[x]` = déjà livré **et** couvert par un test (L0) ; `[ ]` = à livrer dans le lot indiqué. Référentiel : OWASP ASVS niveau 2 (chapitres retenus ci-dessous) et OWASP Top 10.

## 1. En-têtes HTTP exacts

| En-tête | Valeur | Où |
|---|---|---|
| `Content-Security-Policy` (API) | `default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'` | toute réponse `/api/*` |
| `Content-Security-Policy` (HTML, en-tête) | `frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self'` | pages HTML (Worker) |
| CSP (HTML, `<meta>` générée par SvelteKit au build) | `default-src 'none'; script-src 'self' 'sha256-<hash du script d'amorçage>'; style-src 'self'; style-src-attr 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; manifest-src 'self'; worker-src 'self'; base-uri 'self'; form-action 'self'` | pages HTML |
| `Strict-Transport-Security` | `max-age=63072000; includeSubDomains` (`preload` seulement une fois le domaine arrêté, I-01) | tout |
| `X-Content-Type-Options` | `nosniff` | tout |
| `Referrer-Policy` | `strict-origin-when-cross-origin` | tout |
| `Permissions-Policy` | `camera=(), microphone=(), geolocation=(), payment=(), usb=()` | tout |
| `Cross-Origin-Opener-Policy` | `same-origin` | tout |
| `Cross-Origin-Resource-Policy` | `same-origin` | `/api/*` |
| `Cache-Control` | `no-store` (API) · `no-cache` + `Vary: Cookie` (HTML) · `immutable` 1 an (`/_app/immutable/*`) | selon route |

Ajouts L1 : le widget Turnstile exige d'ajouter `https://challenges.cloudflare.com` à `script-src`, `frame-src` et `connect-src`. La SPA n'a qu'un seul `index.html` : cette extension est **globale** (une CSP par page est impossible en SPA statique) ; seul ce domaine est ajouté. Pas de `unsafe-inline` pour les scripts ; seule dérogation : `style-src-attr 'unsafe-inline'` (annonceur de routes SvelteKit, attribut `style` uniquement).

## 2. Liste ASVS retenue

### V2 — Authentification
- [x] (L1) Code OTP 6 chiffres, aléatoire cryptographique, haché HMAC avec pepper, comparaison en temps constant, usage unique, expiration 5 min, 5 essais (doc 06).
- [x] (L1) Délais de renvoi **progressifs** par numéro (60 s → 1 h) et par IP hachée ; Turnstile avant tout SMS ; **échec fermé** si Turnstile injoignable. Pas de plafond par pays ni global (décision du 6/12/2026) : volume surveillé par log `otp.volume`.
- [x] (L1) Aucune énumération de comptes (réponses de même forme, même statut, même messages).
- [ ] (L5) Step-up OTP avant retrait (voir V4 quater) ; gel des retraits 24 h après changement d'appareil **reporté** (aucun identifiant d'appareil avant L9).

### V3 — Sessions
- [x] (L1) Jeton 256 bits, seul le SHA-256 stocké ; cookie `__Host-vb_sid` `HttpOnly; Secure; SameSite=Lax; Path=/` sans `Domain`.
- [x] (L1) Jeton régénéré à chaque connexion ; inactivité 7 j, durée absolue 30 j ; révocation immédiate (vérification en base à chaque requête).
- [x] (L1) Rien dans `localStorage`/`sessionStorage` (test : le front n'appelle jamais ces API pour un jeton).

### V4 — Contrôle d'accès
- [x] (L1) Chaque route authentifiée déclare explicitement son niveau d'accès (`PENDING_PROFILE` / `ACTIVE`) ; par défaut `ACTIVE` exigé.
- [x] (L1) Un utilisateur ne lit que **ses** ressources (le `user_id` vient de la session, jamais du corps ou de l'URL).
- [ ] (L8) RBAC support / finance / admin derrière Cloudflare Access ; chaque action admin produit une ligne d'audit.

### V4 bis — Intégrité des soldes (L3)
- [x] (L3) Seul `postEntry()` écrit dans `ledger_*` (test de garde sur le code source) ; écritures et lignes en ajout seul, soldes modifiables **uniquement** par les lignes (triggers, y compris pour le propriétaire de la base).
- [x] (L3) `balance >= 0` imposé par contrainte sur les comptes joueurs ; Σ des lignes de chaque écriture = 0 vérifié au `COMMIT` ; 20 débits concurrents sur un solde insuffisant ne produisent aucun solde négatif ; une clé d'idempotence rejouée ne change aucun solde.
- [x] (L3) `GET /api/wallet*` : `no-store`, `user_id` pris dans la session uniquement (aucun identifiant de compte ou d'utilisateur accepté du client), aucune référence interne ni note d'ajustement dans les réponses.
- [x] (L3) `check:invariants` : script en lecture seule, sort en code 1 au premier écart, n'affiche aucune donnée personnelle ; exécuté chaque nuit dès L4 (doc 14 § 3).

### V4 ter — Paiements et webhooks (L4, validé le 7/12/2026)
- [ ] (L4) `POST /api/webhooks/saspay` : signature HMAC-SHA256 sur `"{timestamp}.{corps brut}"`, comparaison en **temps constant**, tolérance **300 s** (passé **et** futur), secret courant puis précédent (rotation) ; en cas d'échec `401` générique, **rien** n'est écrit, ni mis en file, ni journalisé en dehors de la raison (`missing_header | stale | bad_signature`).
- [ ] (L4) Le webhook est un **signal** : aucune décision (crédit, échec, montant) n'est prise sur son contenu ; seul `GET /payments/{id}/verify/` fait foi (test : webhook `success` forgé avec la bonne signature mais `/verify/` = `PENDING` → aucun crédit).
- [ ] (L4) Dédoublonnage et idempotence : le même webhook ×5 → un seul message en file et un seul crédit ; deux `settleDeposit` concurrents → un seul crédit (verrou de ligne + clé `deposit:<id>:credit`).
- [ ] (L4) Contrôles de cohérence avant tout crédit (montant entier, `net_amount` = montant, devise XOF, sens `INBOUND`) ; écart → `REVIEW`, aucun crédit, alerte.
- [ ] (L4) Adaptateur SasPay : une seule destination (`SASPAY_BASE_URL`), aucune redirection suivie (`redirect: 'manual'`, 3xx rejetée), délais bornés, pas de log des corps ; `APP_ENV` et URL de base cohérents (production ↔ live, staging ↔ sandbox) sinon refus de démarrer ; la clé `PAYIN` n'est jamais dans le front, les réponses, les logs ni l'audit.
- [ ] (L4) `redirectUrl` renvoyée au front : `https:` seulement (hors local), ≤ 2 048 caractères, sans identifiants ; le front ne redirige jamais sans geste de l'utilisateur et ne rend jamais un texte de SasPay en HTML.
- [ ] (L4) OTP de paiement (avant/après push) : jamais stocké, journalisé ni audité ; 3 essais de confirmation par dépôt ; création de dépôts limitée (10/h, 3 ouverts) pour freiner le *card testing* et l'abus de pushs USSD.
- [ ] (L4) Un joueur ne lit et n'agit que sur **ses** dépôts (`404` indiscernable) ; le numéro débité est saisi par le joueur (pays du compte, mobile valide), jamais renvoyé en clair, et limité à **5 dépôts/heure** tous joueurs confondus pour qu'on ne puisse pas harceler un tiers de demandes USSD.
- [ ] (L4) Rapprochement quotidien : orphelin SasPay, crédit sans contrepartie ou statut divergent → alerte, **jamais** de crédit automatique en dehors de `settleDeposit`.

### V4 quater — Retraits et relais (L5, validé le 7/12/2026)
- [ ] (L5) Bénéficiaire = numéro vérifié du compte, jamais fourni par le client (schéma strict : tout champ `phone`/`msisdn`/`beneficiary` → `400`).
- [ ] (L5) Step-up : code lié au joueur, au montant et au réseau, à usage unique, 5 essais, 5 min ; jamais de code en clair en base ni dans les logs ; délais progressifs propres à l'usage `withdrawal`.
- [ ] (L5) Blocage des fonds et création dans **une** transaction (`FOR UPDATE` sur le joueur) ; règlement/libération par `settleWithdrawal` seul, après `/verify/` ; **aucune libération sur incertitude** (timeout, 5xx, 403 d'exploitation) ; au plus **un** payout par retrait (clé d'idempotence = `withdrawals.id` + journal du relais).
- [ ] (L5) Ordres signés (HMAC-SHA256 sur `"{timestamp}.{corps brut}"`, 120 s, temps constant) ; le relais revérifie signature, expiration, pays, réseau, plafond d'ordre et plafond journalier avant d'appeler SasPay ; vecteurs partagés TypeScript ↔ Go.
- [ ] (L5) La clé `PAYOUT` n'existe que dans l'environnement du relais (test : absente de `env.ts`, de `wrangler.jsonc` et des fichiers du Worker) ; le Worker vérifie les payouts **par le relais**.
- [ ] (L5) Le relais n'écoute que `127.0.0.1`, **aucun port entrant** (scan externe du VPS), unité systemd durcie, Cloudflare Access en plus de la signature.
- [ ] (L5) Approbation manuelle : transitions identiques à l'API, audit avec le nom de l'approbateur, jamais d'`UPDATE` libre ; seuils d'auto-approbation en variables non secrètes.
- [ ] (L5) Aucun numéro en clair, code, signature, clé ni corps d'ordre dans les logs du Worker **et** du relais ; interrupteur `WITHDRAWALS_PAUSED`.
- [ ] (L5) « Gel 24 h après changement d'appareil » : **reporté** (aucun identifiant d'appareil avant L9) ; compensé par « pas d'auto-approbation du 1er retrait » (doc 08 § 20).

### V5 — Validation des entrées
- [x] (L0) Format d'erreur unique ; aucune erreur interne exposée (`internal_error` générique).
- [x] (L1) Tout corps/paramètre passe par un schéma Valibot **strict** (`strictObject`), taille de corps ≤ 4 Ko sur l'auth ; Unicode normalisé NFC pour les noms.
- [x] (L0) SQL paramétré uniquement ; `sql.unsafe` interdit par ESLint (`no-restricted-syntax`) hors migrations.

### V7 — Journalisation
- [x] (L0) Logs JSON, masquage automatique des clés sensibles et des numéros (`maskPhone`) ; un champ ne peut pas écraser `level`/`msg`.
- [x] (L0) `X-Request-Id` jamais repris d'un client (anti-injection de logs).
- [x] (L1) Ni OTP, ni jeton, ni cookie, ni IP en clair dans les logs (test qui parcourt les logs d'un parcours complet). Exception : le **faux** SMS en `APP_ENV=local`.
- [x] (L1) Événements d'audit d'authentification (doc 04 § 3).

### V8 — Protection des données
- [x] (L0) `/api/*` en `no-store` ; jamais de cache sur les données personnelles ou financières (DF-32).
- [x] (L1) Numéro complet visible uniquement par son propriétaire ; masqué partout ailleurs (logs, audit, back-office par défaut).
- [ ] (L9) Test automatisé : aucune réponse `/api/*` (hors catalogue) en cache Service Worker.

### V9 — Communications
- [x] (L0) HSTS ; HTTPS imposé par Cloudflare ; `SASPAY_BASE_URL` du relais en HTTPS obligatoire (HTTP seulement vers `localhost`).
- [ ] (L4) Webhooks : HMAC-SHA256 sur `"{timestamp}.{corps brut}"`, tolérance 300 s, comparaison en temps constant, 401 sans mise en file si invalide.

### V13/V14 — API et configuration
- [x] (L0) Contrôle d'`Origin` sur toute mutation (anti-CSRF) ; routes `/_dev/*` en 404 hors `APP_ENV=local`.
- [x] (L0) CSP stricte sans `unsafe-inline` pour les scripts (vérifiée en navigateur : aucune violation).
- [ ] (L1) Limitation de débit par IP sur les routes d'auth (binding `AUTH_LIMITER`).
- [ ] (L9) Revue complète de cette liste ; écarts acceptés **par écrit**.

## 3. CSRF et origine
`SameSite=Lax` **et** contrôle d'`Origin` strict (égalité avec `APP_ORIGIN`, jamais un préfixe) sur `POST/PUT/PATCH/DELETE`. Exemptions : uniquement `/api/webhooks/saspay` (L4, signature HMAC). Aucun CORS : l'API n'est consommée que depuis la même origine ; aucune réponse n'envoie `Access-Control-Allow-*`.

## 4. Validation des entrées
### V4 quinquies — Jeux et Envol (L6, validé le 8/12/2026)
- [ ] (L6) Résultat, multiplicateur et instant d'encaissement décidés **par le serveur** ; aucun horodatage, multiplicateur ni solde venant du client n'est utilisé.
- [ ] (L6) Graine d'une manche : jamais en base, dans un message, une réponse, un log ou le front **avant** `ENDED` ; engagement (SHA-256) publié avant la première mise ; vecteurs partagés TypeScript ↔ navigateur.
- [ ] (L6) WebSocket : `Origin` strictement égale à `APP_ORIGIN` **avant** la mise à niveau (CSWSH), session `ACTIVE` vérifiée à l'ouverture **et** dans chaque transaction de placement, en-têtes d'identité internes (ceux du client supprimés), quota `GAME_LIMITER`, ≤ 1 Kio et ≤ 5 messages/s par socket, schémas Valibot stricts, aucun jeton dans l'URL ; CSP `connect-src` étendue à l'origine `wss:` de l'application.
- [ ] (L6) Placement atomique : session, solde, phase de mises (`FOR SHARE` sur la manche) et mise (`bet_stake`) dans **une** transaction ; un pari par joueur et par manche (index unique) ; `clientRef` idempotente.
- [ ] (L6) Règlement par `settleBet` seul (garde `WHERE status = 'PLACED'`), `postEntry` seul, aucun appel réseau en transaction ; invariant I6b vert ; rattrapage déterministe par cron.
- [ ] (L6) Aucune confirmation d'encaissement avant l'écriture en base ; aucun solde dans les messages temps réel (DF-32).
- [ ] (L6) Journalisation : `round.exposure`, `bet.large_win` (≥ 1 000 000 XOF), `round.stalled`, `bet.settle_failed` ; jamais de graine, de jeton ni de numéro en clair.
- [ ] (L6) Configuration (`games.config`) validée par schéma ; une valeur invalide arrête le jeu, jamais une valeur par défaut silencieuse ; plafonds de mise et de paiement appliqués côté serveur.

Ordre invariant : taille du corps → JSON → schéma Valibot strict → règles métier (`phone.ts`, doc 03) → quotas → effet. Toute valeur rejetée renvoie `validation_failed` avec la **liste des champs**, jamais la valeur reçue. Les identifiants d'URL sont des UUID validés avant toute requête SQL.

### V4 sexies — Jeux instantanés (L7, ⏳ soumis le 11/12/2026)
- [ ] (L7) Résultat, multiplicateur, paiement et nonce décidés **par le serveur** ; aucun champ de résultat, de paiement, de nonce, de joueur ni d'horodatage n'est accepté du client (`v.strictObject`, test avec chaque champ interdit).
- [ ] (L7) **Graine serveur** : dérivée de `GAME_SEED_KEY` (HMAC), **jamais** en base, dans une réponse, un log ou le front avant la rotation ; test de balayage (réponses, `bets.result/config`, logs capturés) pour chaque jeu ; `GET /api/seeds/current` ne la révèle jamais ; la graine révélée est celle de la paire **précédente** seulement.
- [ ] (L7) **Aucun biais ni rejeu** : `drawInt` par rejet (vecteurs aux bornes), `UNIQUE (seed_id, seed_nonce)`, `next_nonce` ne recule jamais (trigger) ; un joueur ne peut jamais revoir un résultat par un changement de graine client (le nonce ne se remet pas à 1).
- [ ] (L7) **Placement atomique** : session, jeu `live`, config validée, verrou de la paire `FOR UPDATE`, mise (`bet_stake`), `INSERT bets`, règlement (`settleBet`) et `COMMIT` dans **une** transaction ; échec = rien d'écrit, nonce compris ; un pari instantané n'est jamais visible `PLACED` hors `mines` ; test de concurrence (20 paris simultanés) : aucun solde négatif, nonces sans trou, I6b et I6c verts.
- [ ] (L7) **`Idempotency-Key` obligatoire** (UUID) ; rejeu = même résultat, contenu différent = `409 idempotency_conflict` ; double clic = un seul pari.
- [ ] (L7) **Jamais de paiement tronqué** : mise maximale effective calculée côté serveur ; config dont le RTP exact dépasse `rtpBp` ou tombe sous la tolérance → jeu « indisponible » (jamais de valeur par défaut) ; plafond `maxPayout` de `mines` par encaissement automatique.
- [ ] (L7) **Chasse au trésor** : disposition des pièges recalculée à chaque action, jamais stockée ni renvoyée tant que la partie est ouverte (test : balayage des réponses, du stockage et des logs) ; une action = un verrou de ligne ; révéler/encaisser en parallèle ne règle qu'une fois ; case validée (entier de `[0, cells−1]`) ; partie d'un autre joueur = `404 bet_not_found` (aucune fuite).
- [ ] (L7) **Abus** : `BET_LIMITER` par IP, sérialisation par paire, une partie ouverte par joueur et par jeu, rotation refusée pendant une partie ; aucun pari automatique ni en série ; `Origin` vérifiée sur les écritures ; `no-store` sur `/rules`, `/bets*`, `/api/seeds*`.
- [ ] (L7) **Journalisation** : `bet.large_win` (≥ 1 000 000 XOF), `bet.expired` (parties abandonnées), `seed.rotated` (joueur masqué) ; jamais de graine, de disposition, de numéro ni d'IP en clair.
- [ ] (L7) **Secret `GAME_SEED_KEY`** (≥ 32 octets aléatoires) uniquement via `wrangler secret` / `.dev.vars` ; `.dev.vars.example` n'en contient qu'un exemple factice étiqueté ; sa perte rendrait impossibles la vérification des paires non révélées et le recalcul des parties `mines` ouvertes : **sauvegarde de la clé obligatoire avant la mise en production** (emplacement : `<a-completer>`, doc 14 § 10).

## 5. Quotas par route
Doc 05 § 1 (IP, binding Workers Rate Limiting) + doc 06 § 2 (délais progressifs par numéro et par IP, en base). Dépassement : `429` + `Retry-After`. Surveillance non bloquante du volume de SMS par pays et par jour (log `otp.volume`) ; canal d'alerte à définir (I-07).

## 6. Secrets
| Nom | Lot | Emplacement | Rotation |
|---|---|---|---|
| `OTP_PEPPER` (≥ 32 octets aléatoires) | L1 | `wrangler secret`, `.dev.vars` en local | Rotation autorisée : invalide les OTP en cours et réinitialise les compteurs IP (acceptable) |
| `TURNSTILE_SECRET_KEY` | L1 | idem | À la demande |
| `SMS_PROVIDER_API_KEY` | L1 | idem | Selon le fournisseur |
| `SASPAY_PAYIN_KEY`, `SASPAY_WEBHOOK_SECRET` | L4 | Worker | À la demande ; le secret de webhook n'est affiché qu'une fois |
| `SASPAY_WEBHOOK_SECRET_PREVIOUS` *(optionnel)* | L4 | Worker | Posé pendant une rotation du secret de webhook (SasPay ne réaffiche jamais l'ancien) : accepté en plus du courant, **retiré** après la rotation |
| `PAYOUT_ORDER_HMAC_KEY` | L5 | Worker **et** relais | Rotation coordonnée |
| `SASPAY_PAYOUT_KEY` | L5 | **relais seul** (`/etc/vinbet/payout-relay.env`, `0600`) | À la demande |
| `GAME_SEED_KEY` *(≥ 32 octets aléatoires)* | L7 | Worker (`wrangler secret`, `.dev.vars` en local) | **Pas de rotation sans versionner** (`game_seeds.key_version`) : une ancienne version reste nécessaire tant qu'une graine qui en dérive n'est pas révélée ; **à sauvegarder hors du Worker** avant la production |

Règles : un secret **par environnement** ; jamais dans Git, les logs, les erreurs ni le front ; `.dev.vars` ignoré par Git ; `.dev.vars.example` ne contient que des valeurs factices explicitement étiquetées.

## 7. Relais de payout (L5)
Durcissement défini au doc 14 § 8 (aucun port entrant, `ufw`, SSH par clés, unité systemd durcie, Cloudflare Tunnel + Access). Tests : le relais refuse de démarrer s'il écoute hors boucle locale (**fait en L0**, `internal/config`) ; scan de ports du VPS sans port ouvert (L5).

## 8. Tests de sécurité automatisés attendus
- [x] En-têtes de sécurité et `no-store` présents sur `/api/*` ; 404 des routes `_dev` hors local ; 403 sur mutation sans `Origin` correct ; `X-Request-Id` non falsifiable.
- [x] Aucun secret dans les logs/erreurs du relais Go ; configuration invalide = refus de démarrer.
- [ ] (L1) Parcours OTP complet : aucun OTP, jeton ou IP en clair dans les logs ni en base (`code_hash`/`token_hash`/`ip_hash` uniquement).
- [ ] (L1) Énumération : réponses de `otp/start` indiscernables (forme, statut) pour numéro connu / inconnu.
- [ ] (L1) Brute force : 6ᵉ essai refusé ; défi remplacé invalide ; défi réutilisé refusé ; délais de renvoi progressifs respectés.
- [ ] (L1) Fixation de session : le cookie après connexion diffère de tout cookie antérieur.
- [ ] (L1) `npm audit --audit-level=high` sans échec (déjà en CI).
- [ ] (L4) Tests de sécurité du § V4 ter : signature fausse / horodatage à 301 s / en-tête manquant → `401` sans effet ; webhook forgé sans effet financier ; ×5 → un crédit ; aucun OTP, signature, clé ni corps de webhook dans les logs capturés d'un parcours de dépôt complet ; garde `APP_ENV` ↔ URL SasPay.

## 9. Interdits
- Ne jamais désactiver une règle de sécurité pour « faire passer » un test ; ne jamais ajouter `unsafe-inline`/`unsafe-eval` pour les scripts.
- Ne jamais exposer la base (Data API Supabase désactivée, pas de clé `anon`) ni le relais sur un port public.
- Ne jamais logguer : OTP, jetons, clés, cookies, signatures, IP en clair ; numéros toujours masqués.
- Ne jamais faire confiance à un identifiant d'utilisateur venant du client ; ne jamais mettre en cache `/api/*` (sauf catalogue public).
- Ne jamais décider d'un crédit sur le contenu d'un webhook ; ne jamais exempter une autre route que `/api/webhooks/saspay` du contrôle d'`Origin`.
