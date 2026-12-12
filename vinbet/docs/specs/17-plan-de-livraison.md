# 17 — Plan de livraison par lots

> **Statut :** validé · **Pour :** Claude Code, qui avance **un lot à la fois**, dans l'ordre.
> **Règle d'or :** un lot n'est commencé que si (1) le lot précédent respecte ses critères de sortie, (2) **tous les docs requis du lot existent et sont validés**. S'il en manque un : le rédiger d'abord selon [`docs/architecture/02-documents-de-cadrage-claude-code.md`](../architecture/02-documents-de-cadrage-claude-code.md), le soumettre au porteur du projet, puis coder.

## Vue d'ensemble

| Lot | Objectif | Docs requis (à lire avant) | Docs à rédiger juste avant ce lot |
|---|---|---|---|
| **L0** | Squelette, CI, santé | 01, 02, 03, 14 | — (déjà rédigés) |
| **L1** | Inscription et connexion par OTP | 03, 04, 05, 06, 13 | **04** (tables auth), **05** (routes auth), **06**, **13** |
| **L2** | Catalogue des 5 jeux | 04, 05, 10, 11 | **10** (fiches courtes), **11**, compléments 04/05 |
| **L3** | Grand livre et portefeuille | 04, 07, 16 | **07**, **16**, compléments 04 |
| **L4** | Dépôts SasPay | 05, 08, 13, `docs/vendor/saspay/` | **08** (partie dépôt), copie locale de la doc SasPay |
| **L5** | Retraits + relais Go | 08, 13, 14 | **08** (partie retrait + protocole relais) |
| **L6** | Socle de jeux + Envol (Crash) | 09, 10/envol | **09**, **10/envol** (complète) |
| **L7** | Les 4 autres jeux | 09, 10/<slug> | **10/des-duel**, **10/roue**, **10/pile-face**, **10/tresor** (complètes) |
| **L8** | Back-office + points d'extension conformité | 12, 15 | **12**, **15** |
| **L9** | Finition PWA, performance, durcissement | 11, 13, 16 | mise à jour de 11, 13, 16 |

Chaque lot se termine par : tests verts, CI verte, `CLAUDE.md` et docs mis à jour avec ce qui a **réellement** été fait, un récapitulatif au porteur du projet (fait, pas fait, écarts, décisions à prendre).

---

## L0 — Squelette, outillage, santé

**Objectif :** un projet qui démarre en local, se teste, se déploie en staging, et répond `GET /api/health`.

Périmètre :
- npm workspaces conformes au doc 02 ; `tsconfig.base.json` strict ; ESLint + Prettier ; `.nvmrc` (Node 24).
- `docker-compose.yml` (PostgreSQL 17), `.env.example`, `apps/api/.dev.vars.example`.
- `dbmate` + première migration **technique** seulement (extension `pgcrypto`, rôle applicatif si pertinent en local). Les tables métier arrivent avec leur lot.
- `apps/api` : Hono, type `Env`, logger JSON avec masquage, `AppError` + format d'erreur unique, `X-Request-Id`, en-têtes de sécurité de base (CSP, HSTS, `X-Content-Type-Options`, `Referrer-Policy`, `frame-ancestors 'none'`), `GET /api/health`, cron `*/5` de santé, montage conditionnel de `src/dev/`.
- `apps/web` : SvelteKit SPA, thèmes encre/indigo (cookie `vb_theme` attribué par le Worker), page d'accueil vide aux couleurs de la marque, `lib/api/client.ts`, `lib/i18n/fr.ts`.
- `packages/shared` : `countries.ts` (existant) + tests du doc 03 qui ne dépendent pas de `phone.ts`, `errors.ts`, `money.ts`.
- `apps/payout-relay` : module Go minimal (`/healthz`, lecture de configuration avec échec si une variable manque, tests).
- CI dans `.github/workflows/vinbet-ci.yml` (exception validée, DF-35). Déploiement staging **dès que les informations du doc 14 § 10 sont fournies** ; d'ici là, L0 se termine en local + CI.

Critères de sortie : ceux du doc 14 § 9 + tests de cohérence de `countries.ts`.

## L1 — Inscription et connexion par OTP

**Objectif :** parcours complet « pays + numéro → OTP → prénom + nom → accueil connecté », et la connexion avec le même parcours.

Périmètre : `phone.ts` (validation partagée), tables `users`, `auth_identities`, `otp_challenges`, `sessions`, `audit_log` ; routes `POST /api/auth/otp/start`, `POST /api/auth/otp/verify`, `PATCH /api/me`, `GET /api/me`, `POST /api/auth/logout` ; Turnstile ; interface `SmsProvider` + faux SMS local ; quotas ; cookie `__Host-vb_sid` ; middleware de session ; contrôle d'`Origin` ; écrans de sélection du pays (7 pays uniquement), du numéro, du code, du nom ; route `/_dev/last-otp` (local seulement) pour l'E2E.

Critères de sortie (en plus de ceux du doc 06) :
- Seuls les 7 pays sont proposés ; un indicatif hors liste est refusé par l'API **sans envoi de SMS**.
- 6ᵉ code faux → défi verrouillé ; code expiré refusé ; code réutilisé refusé.
- Un compte `PENDING_PROFILE` ne peut rien faire d'autre que compléter son nom.
- E2E : inscription complète, déconnexion, reconnexion avec le même numéro.

## L2 — Catalogue des 5 jeux

**Objectif :** l'accueil affiche les 5 jeux depuis la base ; chaque jeu a sa page « Bientôt disponible » tant que son moteur n'existe pas.

Périmètre : table `games` + seed (Envol, Dés Duel, La Roue, Pile ou Face, Chasse au trésor, tous en `coming_soon`) ; `GET /api/games` (public, cache court, ETag) ; `GET /api/games/:slug` ; cartes génériques ; route `/jeux/[slug]` avec `import()` dynamique par `engine_type` et repli « Bientôt disponible » ; vignettes provisoires.

Critères de sortie : modifier le nom, l'ordre ou le statut d'un jeu en base se reflète sans redéploiement ; un `engine_type` inconnu ne casse pas la page ; aucun nom de jeu n'est codé en dur dans le front.

## L3 — Grand livre et portefeuille

**Objectif :** des soldes justes et prouvables, avant tout mouvement d'argent réel.

Périmètre : tables `ledger_accounts`, `ledger_entries`, `ledger_postings`, triggers (Σ = 0 différé, append-only) ; création des comptes à l'inscription ; `postEntry()` ; `GET /api/wallet` (solde) ; `GET /api/wallet/transactions` (historique paginé) ; écran Portefeuille ; script `check:invariants` ; écriture d'ajustement (réservée au futur back-office, testée dès maintenant).

Critères de sortie : tests de propriétés (séquences aléatoires d'opérations → invariants toujours vrais) ; tests de concurrence (N débits simultanés sur un solde insuffisant → aucun solde négatif) ; rejouer une écriture avec la même clé d'idempotence ne change rien.

## L4 — Dépôts SasPay

**Objectif :** déposer depuis le pays du profil, en softpay (push ou redirection), crédité uniquement après `/verify/`.

Périmètre : copie de la doc SasPay dans `docs/vendor/saspay/` ; `tools/fake-saspay` (softpay, checkout-sessions, verify, networks, my-rates, numéros magiques, envoi de webhooks signés) ; adaptateur `providers/saspay` ; table `deposits` + `webhook_events` ; `GET /api/deposit/options`, `POST /api/deposits`, `GET /api/deposits/:id` ; webhook `POST /api/webhooks/saspay` + file + consommateur ; cron de réconciliation, d'expiration et de rapprochement ; écrans Caisse → Dépôt (opérateurs du pays, consignes OTP avant ou après paiement, attente de validation, retour après redirection) ; checkout hébergé en secours.

Critères de sortie :
- Scénarios fake-saspay **et** sandbox : `…0` crédité, `…1` échec sans crédit, `…2` échec, `…9` en attente puis expiré.
- Webhook dupliqué ×5 → un seul crédit. Webhook à signature fausse ou à horodatage de plus de 300 s → 401, rien en file.
- Webhook jamais reçu → crédit par la réconciliation (via `/verify/`).
- Un utilisateur nigérien voit Airtel Money et le message DF-07.

## L5 — Retraits + relais Go

**Objectif :** retirer vers son numéro vérifié, avec blocage des fonds, approbation et payout via le relais à IP fixe.

Périmètre : table `withdrawals` ; step-up OTP ; `POST /api/withdrawals`, `GET /api/withdrawals/:id` ; règles d'auto-approbation (seuils paramétrables) et état `APPROVED` en attente si besoin d'une validation manuelle (validée par script ou SQL contrôlé jusqu'au back-office L8) ; ordre signé → file → relais ; relais Go complet (vérification de l'ordre, plafonds, appel `POST /payouts/initialize/` avec `Idempotency-Key`) ; gestion des états `UNKNOWN` ; `/payouts/{id}/verify/` demandé **par le relais** (la clé du Worker n'a pas le scope `PAYOUT`, doc 08 § 22, décision W-4) ; déploiement du VPS (doc 14 § 8) ; écrans Caisse → Retrait.

Critères de sortie : timeout simulé à l'appel du payout → aucun double payout ; payout `FAILED` → fonds libérés ; ordre falsifié ou expiré refusé par le relais ; le relais n'expose aucun port public (vérifié par scan) ; test sandbox de bout en bout.

**État (7/12/2026) :** terminé **en local + CI**, **non validé en sandbox**. Critères vérifiés par les tests : timeout simulé sans double payout, payout `FAILED` libéré, ordre falsifié/expiré refusé par le relais (tests Go). **Non vérifiés (infrastructure, I-11) :** scan de ports du VPS, déploiement du VPS, test sandbox de bout en bout.

## L6 — Socle de jeux + Envol (Crash)

> **Docs de L6 (8/12/2026) :** [09 — socle des jeux](09-socle-jeux.md) et [10/envol — fiche complète](10-jeux/envol.md), compléments 04 § 2 sexies, 05 § 3 sexies, 11 § 2 sexies, 13 § V4 quinquies, 14. **Validés par le porteur du projet le 8/12/2026** (décisions G-1 à G-10 et E-1 à E-10, sans modification). **Lot terminé le 8/12/2026 — en local + CI** ; Envol reste `coming_soon` (E-10), non joué contre de vrais paiements (L4/L5 non validés en sandbox).

**Objectif :** premier jeu jouable en argent réel, équitable et vérifiable.

Périmètre : interface `GameEngine`, RNG vérifiable (engagement, révélation, page « Vérifier une partie »), tables `game_rounds`, `bets` ; écritures `bet_stake`/`bet_win` via `postEntry()` ; Durable Object `CrashRoom` (phases, WebSocket, encaissement manuel et automatique, reprise après coupure) ; écran de jeu ; passage d'Envol en `active`.

Critères de sortie : simulation de 1 M de manches → RTP dans la tolérance définie par la fiche ; aucune mise acceptée hors phase ; déconnexion pendant la manche sans perte ni double gain ; le résultat d'une manche est recalculable à partir des graines révélées.

## L7 — Les 4 autres jeux

> **Docs de L7 (11/12/2026) — ✅ validés par le porteur du projet le 12/12/2026 :** [09 § 14 (jeux instantanés)](09-socle-jeux.md), fiches complètes [pile-ou-face](10-jeux/pile-ou-face.md), [des-duel](10-jeux/des-duel.md), [la-roue](10-jeux/la-roue.md), [chasse-au-tresor](10-jeux/chasse-au-tresor.md), compléments 04 § 2 septies, 05 § 3 septies, 07 (I6c), 11 § 2 septies, 13 § V4 sexies, 14. Décisions J-1 à J-12 (communes), P-1 à P-5, D-1 à D-6, R-1 à R-7, C-1 à C-10. Code livré en local + CI le 12/12/2026 ; les 4 jeux restent `coming_soon` (J-12).

**Objectif :** Dés Duel, La Roue, Pile ou Face, Chasse au trésor jouables, chacun sur le socle L6.

Périmètre : migration `game_seeds` + colonnes d'instantané de `bets` ; code partagé `packages/shared/src/games/{draw,coinflip,dice,wheel,mines,instant-config}.ts` (+ vecteurs produits par un script de référence indépendant) ; module `apps/api/src/games/` (paires de graines, `placeInstantBet`, `settleBetIn`, routes `/rules`, `/bets*`, `/api/seeds*`, expiration des parties `mines`) ; moteurs du front et onglet « Mes parties » de `/verifier` ; `GAME_SEED_KEY` et `BET_LIMITER` ; `check:invariants` I6c.

Critères de sortie : par jeu, tests statistiques de RTP (1 M de paris simulés, ±4 σ) et RTP exact par énumération, cas limites de la fiche couverts, passage en `live` par simple mise à jour en base — **mais les 4 jeux restent `coming_soon`** à la fin du lot (J-12) ; CI complète verte.

## L8 — Back-office + points d'extension conformité

**Objectif :** opérer la plateforme sans SQL manuel, et accueillir plus tard les exigences juridiques.

Périmètre : routes `/admin` derrière Cloudflare Access + RBAC (support, finance, admin) ; recherche d'utilisateur, détail du compte et du grand livre, file de retraits à valider (double validation au-delà d'un seuil), gestion du catalogue de jeux, ajustements de solde par écriture, journal d'audit ; points d'extension du doc 15 (pages de contenu, CGU versionnées, `kyc_level`, limites joueur, drapeaux par pays) **sans contenu juridique**.

Critères de sortie : chaque action admin produit une ligne d'audit ; un rôle « support » ne peut ni valider un retrait ni modifier un solde ; une nouvelle version des CGU impose une ré-acceptation à la connexion suivante.

## L9 — Finition PWA, performance, durcissement

**Objectif :** prêt pour la production.

Périmètre : manifeste final et icônes (dont maskable), Service Worker (règles par route du doc 11), invite d'installation (Android) et aide iOS, page hors ligne, budget de performance (≤ 150 Ko JS gzip au premier chargement, LCP < 2,5 s en « Fast 3G »), audit d'accessibilité, revue de sécurité (checklist doc 13), alertes de production, test de restauration de sauvegarde.

Critères de sortie : test automatisé qui prouve qu'aucune réponse `/api/*` (hors catalogue) n'est en cache ; Lighthouse PWA et performance aux seuils fixés ; checklist doc 13 entièrement cochée ou écarts acceptés par écrit.
