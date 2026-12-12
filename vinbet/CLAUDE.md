# VinBet — mémoire projet pour Claude Code

Plateforme de jeux en ligne (PWA) pour 7 pays d'Afrique de l'Ouest, avec paiements mobile money via SasPay. Démarrage léger (~5 000 utilisateurs), mais **argent réel** : la justesse prime sur la vitesse.

> Tout le travail se fait dans `vinbet/` (cf. `CLAUDE.md` racine). Seule exception (validée) : les workflows `.github/workflows/vinbet-*.yml` à la racine (doc 14 § 6).

## État du projet

- **Lots terminés : L0** (squelette, outillage, santé), **L1** (inscription et connexion par OTP), **L2** (catalogue des 5 jeux), **L3** (grand livre et portefeuille), **L4** (dépôts SasPay), **L5** (retraits + relais Go), **L6** (socle de jeux + Envol) et **L7** (les 4 autres jeux) **en local + CI** — le déploiement staging attend les infos du doc 14 § 10 ; les vrais SMS (I-08) et les vraies clés Turnstile (I-09) aussi. **L4 : les scénarios contre le faux SasPay passent ; les scénarios « sandbox » (numéros `…0/1/2/9`) restent à jouer, donc *non validés en sandbox*, tant que les clés sandbox SasPay (I-10) n'existent pas.** **L5 : les scénarios contre le faux SasPay et le faux relais passent (API, Go, E2E) ; *non validés en sandbox* tant que la clé SasPay `PAYOUT` sandbox, le VPS et son IP déclarée n'existent pas (I-11) — scan de ports du VPS compris.** **L6 : terminé le 8/12/2026 (docs 09 et 10/envol validés, décisions G-1 à G-10 et E-1 à E-10) ; Envol reste `coming_soon` (E-10) : passage à `live` par `UPDATE games SET status = 'live' WHERE slug = 'envol'` sur accord du porteur du projet ; jamais joué avec de vrais paiements (L4/L5 non validés en sandbox).** **L7 : terminé le 12/12/2026 (docs validés, décisions J-1 à J-12, P-1 à P-5, D-1 à D-6, R-1 à R-7, C-1 à C-10) ; Pile ou Face, Dés Duel, La Roue et Chasse au trésor restent `coming_soon` (J-12) : passage à `live` jeu par jeu, par `UPDATE games SET status = 'live' WHERE slug = '<slug>'`, sur accord du porteur du projet ; jamais joués avec de vrais paiements. Prochain lot : L8 (conformité, back-office…, cf. doc 17) — docs à rédiger et faire valider d'abord.** Valeurs fournies : dépôt 2 000 à 1 000 000 XOF ; pour L6 : mise 250 à 500 000 XOF, RTP d'Envol 97 % (doc 18 § 5). Reste côté L3 : les `REVOKE` du rôle applicatif (doc 07 § 10) à la création de l'infrastructure (I-06). Mettre à jour cette ligne à chaque fin de lot.
- Existant : monorepo complet (`apps/api`, `apps/web`, `apps/payout-relay`, `packages/shared`, `tools/`, `db/`), `docs/brand/`, `brand/logo/`, `themes/` (tokens CSS `--vb-*`, thèmes encre et indigo). Tables : `users`, `auth_identities`, `otp_challenges`, `sessions`, `audit_log` (ajout seul, triggers), `games` (5 jeux seedés par la migration), `ledger_accounts`, `ledger_entries`, `ledger_postings` (grand livre, ajout seul), `deposits` (ajout seul, `created_at` immuable), `webhook_events`, `withdrawals` (machine d'état gardée par trigger, défis step-up dans `otp_challenges`), `game_rounds` et `bets` (L6, `games.config` en JSON par jeu), `game_seeds` (L7, paire de graines par joueur) et colonnes d'instantané de `bets`. Écrans : `/connexion`, `/bienvenue`, `/` (catalogue), `/jeux/[slug]`, `/portefeuille`, `/caisse/depot`, `/caisse/depot/[id]`, `/caisse/retrait`, `/caisse/retrait/[id]`, `/verifier` (publique, L6 ; section « Mes parties » avec session, L7) ; `/jeux/[slug]` sert les 5 jeux. A/B des thèmes **50/50 pour tous**, sans consentement (DF-34).

## Documents à lire

| Quand | Lire |
|---|---|
| Toujours, avant de coder | [`docs/specs/01-decisions-figees.md`](docs/specs/01-decisions-figees.md), [`docs/specs/02-structure-et-conventions.md`](docs/specs/02-structure-et-conventions.md), [`docs/specs/17-plan-de-livraison.md`](docs/specs/17-plan-de-livraison.md) |
| Pays, numéros, opérateurs | [`docs/specs/03-referentiel-pays-reseaux.md`](docs/specs/03-referentiel-pays-reseaux.md) |
| Environnements, config, secrets, déploiement, relais | [`docs/specs/14-environnements-et-deploiement.md`](docs/specs/14-environnements-et-deploiement.md) |
| Ce qu'on peut développer sans Supabase, Cloudflare ni secrets GitHub (ordre des lots, suivi) | [`docs/specs/18-roadmap-sans-infrastructure.md`](docs/specs/18-roadmap-sans-infrastructure.md) |
| Infos d'infrastructure pas encore fournies (domaine, Supabase, SasPay, SMS…) | doc 14 § 10 — **ne jamais inventer de valeur** : utiliser un placeholder `<a-completer>` et le signaler |
| Contexte et justifications | [`docs/architecture/01-architecture-systeme.md`](docs/architecture/01-architecture-systeme.md) |
| Liste complète des docs de cadrage | [`docs/architecture/02-documents-de-cadrage-claude-code.md`](docs/architecture/02-documents-de-cadrage-claude-code.md) |
| Interface, couleurs, ton | `docs/brand/` (surtout 02, 07, 09) |

### Les autres docs se rédigent au fur et à mesure

Existent : **01, 02, 03, 14, 17, 18**, **09 (socle des jeux, L6)**, **07 (grand livre)**, **08 (paiements SasPay, partie dépôt — validé)**, et **04, 05, 06, 13** (validés le 6/12/2026 ; 04, 05 et 13 se complètent lot par lot), plus **10 (fiches courtes) et 11 (front)** (11 se complète lot par lot). Les autres (09 socle jeux, 10 fiches complètes avant L6/L7, 12 back-office, 15 extensions conformité, 16 tests) sont rédigés **juste avant le lot qui en a besoin** (tableau du doc 17).

Procédure au début de chaque lot :
1. Lire dans le doc 17 la liste des docs requis du lot.
2. Pour chaque doc manquant : le rédiger dans `docs/specs/` en suivant sa fiche du doc 02 d'architecture et les principes de rédaction (décider plutôt que discuter, valeurs chiffrées, critères *Étant donné / Quand / Alors*, section « Interdits »).
3. **Le soumettre au porteur du projet et attendre sa validation avant de coder.**
4. Coder le lot, puis vérifier ses critères de sortie.
5. Fin de lot : mettre à jour ce fichier (état, commandes réelles) et les docs touchés avec ce qui a **réellement** été fait.

## Stack (détail et justification : doc 01)

- Un **Worker Cloudflare** sert la PWA (assets statiques) et l'API `/api/*` : TypeScript strict, **Hono**, **Valibot**.
- Front : **Svelte 5 + SvelteKit** en SPA statique (`adapter-static`), Service Worker maison.
- Base : **PostgreSQL Supabase** (plan payant) via **Hyperdrive**, driver `postgres`, **SQL sans ORM**, migrations **dbmate**. Aucun programme de « réveil » de la base.
- Asynchrone : **Queues** + **Cron Triggers**. Temps réel (Crash) : **Durable Objects**.
- Retraits : relais **Go** sur VPS à IP fixe, via Cloudflare Tunnel.
- Monorepo **npm workspaces** : `apps/api`, `apps/web`, `apps/payout-relay`, `packages/shared`, `tools/`, `db/`.

## Commandes

Prérequis : **Node 24 / npm 11** (`.nvmrc`), Docker, Go ≥ 1.24. ⚠️ npm 10 (livré avec Node 22) plante sur l'arbre de dépendances de Vitest 4 (`Cannot read properties of null (reading 'edgesOut')`) : utiliser Node 24, ou `npx npm@11 …`.

```bash
cd vinbet && cp .env.example .env
docker compose up -d db          # PostgreSQL 17 (bases vinbet + vinbet_test). Sans Docker : tools/scripts/pg-local.sh start
npm ci && npm run db:migrate
npm run dev                      # web (5173) + api (8787) + fake-saspay (8788)
npm test                         # migre vinbet_test puis lance les tests de chaque workspace (vraie base)
npm run test:e2e                 # crée/complète apps/api/.dev.vars (secrets factices), migre, build du web (Turnstile factice), Playwright contre `wrangler dev` (PW_CHROMIUM_PATH = Chromium préinstallé)
npm run lint && npm run typecheck && npm run build   # lint lance d'abord `svelte-kit sync` (sans les types générés, la règle de navigation de Svelte ne voit plus `resolve()` : avertissement « directive inutilisée » en CI)
npm run withdrawals -- list|approve <id> --by <nom>|reject <id> --by <nom> --reason <texte>   # approbation MANUELLE des retraits (jusqu'à L8)
npm run check:invariants [-- --test]  # invariants du grand livre (dont I6a retraits, I6b paris et I6c paris instantanés) (DATABASE_URL, ou la base de test avec --test) ; code 1 au premier écart
npm run db:migrate | db:rollback | db:new <nom> | db:seed | db:reset   # dbmate ; reset/seed refusés hors base locale
cd apps/payout-relay && go vet ./... && go test -race ./...             # + staticcheck (voir CI)
```

### Particularités de l'outillage (constatées en L0)

- **SvelteKit 3** : plus de `svelte.config.js`, la config (adapter, CSP) est dans `apps/web/vite.config.ts` ; `$lib` est remplacé par `#lib/…` (imports avec extension `.ts`) ; `tsconfig` étend `$app/tsconfig`.
- **Tests d'API** : `@cloudflare/vitest-plugin` (l'ancien `vitest-pool-workers` est déprécié), dans workerd, sur PostgreSQL réel (`TEST_DATABASE_URL`). Faux `ASSETS` : le build du web n'est pas requis.
- `apps/web/static/{themes,icons,favicon.ico}` et `src/lib/assets/` sont **générés** depuis `themes/` et `brand/logo/dist/` (`npm run sync:brand -w @vinbet/web`) et ignorés par Git : ne jamais les éditer.
- Le Worker passe en premier sur toutes les pages HTML (attribution du thème A/B, DF-34) : voir `run_worker_first` dans `wrangler.jsonc`.
- `tools/scripts/pg-local.sh` : PostgreSQL local sans Docker (sessions cloud), écoute `127.0.0.1` seulement.

### Particularités de l'authentification (constatées en L1)

- **Délais OTP progressifs** (60 s, 2 min, 5 min, 15 min, 1 h par numéro sur 24 h ; 10 envois libres/h puis mêmes paliers par IP hachée) **à la place de tout plafond** de SMS : risque de *SMS pumping* à surveiller (log `otp.volume`, alerte I-07). Deux connexions rapprochées du même numéro sont donc refusées : en test/E2E, vider les défis (`POST /api/_dev/otp-reset`, `auth-reset`) ou vieillir les lignes en SQL.
- **Fournisseurs factices** (`SMS_PROVIDER=fake`, `TURNSTILE_PROVIDER=fake`) acceptés **uniquement** en `APP_ENV=local` (sinon la requête échoue en 500). `.dev.vars` doit contenir `OTP_PEPPER` (exemple factice dans `.dev.vars.example`). Le vrai fournisseur SMS reste à écrire (I-08).
- **Tests d'API** : `testEnv()` désactive les limiteurs de débit (leurs compteurs sont partagés entre tests) ; les fichiers de test s'exécutent en série (`fileParallelism: false`) sur la même base ; `audit_log` n'est jamais vidé (trigger).
- Routes métier futures : `withDb` → `requireSession` → `requireActive` (un `PENDING_PROFILE` y reçoit `profile_incomplete`). Seules `me` et `logout` n'exigent pas `requireActive`.
### Particularités du catalogue (constatées en L2)

- Le catalogue est **en base** (`games`) : nom, ordre ou statut se changent par `UPDATE`, visibles en **≤ 30 s** (`Cache-Control: public, max-age=30` + ETag ; un rechargement de page ne revalide pas les sous-ressources). Seul `/api/games*` est cacheable côté client : `apiRequest` lève une `RangeError` pour toute autre route avec `cache: 'default'`.
- Aucun nom de jeu dans le code du front (test `no-hardcoded-games.test.ts`). Moteurs : table `lib/engines/index.ts` **vide** jusqu'à L6/L7 ; un `engine_type` inconnu ou un jeu non `live` replie sur « Bientôt disponible ».
- Tests d'API qui modifient `games` : snapshot avant, restauration après chaque test (`catalog.test.ts`). E2E : `catalogue.spec.ts` lit/modifie `games` avec `postgres` (via `DATABASE_URL`), se connecte **une seule fois** par fichier (le limiteur local `AUTH_LIMITER` autorise 20 req/min : ne pas multiplier les connexions) et vérifie les changements dans un contexte Playwright neuf (cache HTTP vide).
- Web : état de session en mémoire (`stores/session.svelte.ts`), garde de navigation dans `+layout.svelte` (`lib/auth/guard.ts`) ; CSP étendue à `https://challenges.cloudflare.com` (script, frame, connect).

### Particularités du grand livre (constatées en L3)

- **`postEntry(tx, entry)`** (`apps/api/src/modules/wallet/post-entry.ts`) est la seule porte d'écriture (un test échoue si `INSERT/UPDATE/DELETE ledger_*` apparaît ailleurs). L'appelant ouvre la transaction (`sql.begin`) : changement d'état métier et écriture se valident ensemble, aucun appel réseau dedans. Les écritures de chaque opération sont des fonctions pures dans `operations.ts` (`depositEntry`, `betStakeEntry`…).
- **Le solde est tenu par la base** : un trigger `BEFORE INSERT` sur `ledger_postings` met à jour `ledger_accounts` (`balance`, `version`) et renseigne `balance_after` et `account_seq` ; un compte ne se modifie pas autrement, les écritures et lignes sont en ajout seul, l'équilibre (Σ = 0, ≥ 2 lignes) est vérifié au `COMMIT`. Comptes d'un joueur créés par trigger sur `users`.
- **Les utilisateurs ne se suppriment plus** (clés étrangères du grand livre) : `resetDb()` (tests) et `POST /api/_dev/auth-reset` (E2E) « retirent » les anciens utilisateurs (numéro `+999…`) au lieu de `TRUNCATE users`. Ne jamais contourner les triggers du grand livre dans un test, sauf dans une transaction annulée (`ALTER TABLE … DISABLE TRIGGER`).
- Tests : `wallet.property.test.ts` (graine `PROPERTY_SEED`, séquences `PROPERTY_RUNS`, par défaut 50 × 40 ; rejouer un échec avec la graine affichée), `wallet.concurrency.test.ts` (connexions multiples via `withLedgerSql`), `ledger-migration.test.ts`, `wallet.postentry.test.ts`, `wallet.routes.test.ts`. `GET /api/wallet*` : `no-store`, lecture seule, solde de la session uniquement. L'E2E alimente le grand livre en SQL (`portefeuille.spec.ts`) car les routes de dépôt et de mise n'existent pas encore.

### Particularités des dépôts (constatées en L4)

- **Flux** : `POST /api/deposits` (clé `Idempotency-Key` = id du dépôt) → softpay SasPay → `PENDING` ; le joueur suit `GET /api/deposits/:id` et le front appelle `POST /api/deposits/:id/refresh` toutes les 15 s (serveur : 1 appel/5 s/dépôt). **Seul `settleDeposit` crédite** (après `GET …/verify/` = `SUCCESS`, écriture `depositEntry`, clé `deposit:<id>:credit`) ; webhook, rafraîchissement et crons passent tous par lui. Expiration : `PENDING` > 1 h → `EXPIRED`, revérifié 7 jours. Plafonds : 3 dépôts ouverts, 10 créations/h/joueur, 5/h/numéro payeur. Limiteur par IP dédié `DEPOSIT_LIMITER` (60 req/min, création et rafraîchissement) : il ne partage plus le quota de `AUTH_LIMITER`.
- **Webhook** `POST /api/webhooks/saspay` : signature HMAC et horodatage (±300 s) vérifiés sur le corps brut avant tout ; dédoublonnage dans `webhook_events` ; message envoyé dans la file `vinbet-saspay-webhooks` ; le consommateur (`queue()` de `index.ts`) est idempotent (ack / nouvel essai `min(300, 10 × tentative)` s / 30 s sur exception). Route exemptée du contrôle d'origine. **Crons** : `*/5 * * * *` (santé + réconciliation des dépôts), `0 * * * *` (purge, dont `webhook_events` > 90 j), `0 3 * * *` (rapprochement quotidien + invariants).
- **Faux SasPay** (`tools/fake-saspay`, port 8788, `APP_ENV=local` seulement) : démarré par `npm run dev` ; les tests d'API l'utilisent **en mémoire** (`createFakeSaspay`, `deposit-helpers.ts`), l'E2E en processus (Playwright `webServer`, webhooks vers `localhost:8787`, secret `whsec_fake_local_only`). Chiffre final du numéro payeur : `0` succès, `1`/`2` échec, `9` en attente indéfinie ; code OTP factice `123456`. Pilotage par `/_fake/*` (webhook rejoué, signature/horodatage faux, panne, silence, statut forcé).
- **Pièges** : workerd ne supporte pas `redirect:'error'` → l'adaptateur utilise `redirect:'manual'` et rejette tout 3xx ; les tests vieillissent un dépôt avec `ageDeposit` (désactive le trigger `deposits_guard_row` dans **une seule** transaction) ; `closeLeftoverDeposits` en `beforeEach` ; le plafond de 5 dépôts/h par numéro payeur impose des numéros payeurs neufs par test (`payerPhone`) ; l'E2E (`depot.spec.ts`) fait un seul `auth-reset` puis une connexion par pays, et deux `beforeAll` (dépôt, portefeuille) ont un délai de 150 s car le limiteur local peut imposer 60 s d'attente.
- **Sécurité** : jamais de journal du code OTP, de la signature, des clés ni des numéros en clair ; URL de redirection acceptée seulement en https (http `localhost` en local) ; clé PAYIN uniquement dans le Worker ; le paramètre `redirect` de `/connexion` n'accepte que `/caisse/depot/<uuid>`.

### Particularités des retraits (constatées en L5)

- **Flux** : `POST /api/withdrawals/otp` (code SMS au numéro **vérifié du compte**, lié à `sha256("withdrawal|<réseau>|<montant>")`) → `POST /api/withdrawals` (`Idempotency-Key`) vérifie le code, bloque les fonds (`withdrawal_hold`) et décide l'approbation **dans une seule transaction**. Aucune route n'accepte de bénéficiaire. États : `HELD → APPROVED → SENDING → PENDING → PAID`, `FAILED/REJECTED/CANCELLED` (fonds rendus), `UNKNOWN`, `REVIEW` ; trigger `withdrawals_guard`, invariant I6a. Le 1er retrait d'un joueur n'est **jamais** auto-approuvé : `npm run withdrawals -- approve <id> --by <nom>` (le script appelle les mêmes fonctions que l'API, pas d'`UPDATE` libre).
- **Règle d'or** (doc 08 § 22) : on ne libère l'argent que sur un rejet **définitif** du relais (`rejected`) ou un `/verify/` à `FAILED`. Tout le reste (timeout, 403/422/429/5xx de SasPay, **toute** réponse 4xx/5xx/3xx du relais lui-même) est `unknown` : argent bloqué, **même `orderId` rejoué** (`Idempotency-Key` = id du retrait + journal du relais), alerte (`payout.provider_blocked`, `payout.relay_refused`…), `REVIEW` après 24 h depuis `approved_at`. Seul `settleWithdrawal` règle ou libère (webhook, cron et file y passent) ; le Worker n'appelle jamais SasPay pour un payout : tout passe par le relais (`providers/payout-relay`, ordres signés HMAC, tolérance 120 s, CF-Access en plus) et la clé `PAYOUT` n'existe que dans le relais.
- **Asynchrone** : file `vinbet-payout-orders` (6 reprises : 10 s, 30 s, 2 min, 5 min, 10 min, 30 min, puis `UNKNOWN`), modèle « outbox » : le cron `*/5` remet en file ce qui a été perdu (et envoie en ligne si la liaison `PAYOUT_QUEUE` est absente), vérifie les `PENDING` de plus de 3 min, reprend `SENDING`/`UNKNOWN`. Rapprochement quotidien (03:00). Interrupteur `WITHDRAWALS_PAUSED`. Seuils d'auto-approbation en variables du Worker.
- **Relais Go** (`apps/payout-relay`) : écoute `127.0.0.1` seulement, journal `payouts.jsonl` (`fsync` avant chaque appel SasPay), plafonds propres (indépendants du Worker), vecteurs de signature partagés avec le Worker (`packages/shared/test-vectors/payout-order.json`). En local, le Worker parle au **faux relais** du faux SasPay (`http://localhost:8788/relay`, `PAYOUT_RELAY_URL`).
- **Faux SasPay** : clé PAYOUT distincte de la clé PAYIN ; chiffre final du **numéro bénéficiaire** (= celui du compte) : `0` succès, `1` `FAILED`, `2` rejet définitif à l'initialisation, `9` attente indéfinie (les autres chiffres : succès). Frais simulés : 1 % (arrondi inférieur), `DEDUCTED`.
- **Pièges** : les délais d'envoi de code du step-up sont comptés **séparément** de l'auth, mais par numéro : les tests vieillissent `otp_challenges` (`purpose='withdrawal'`) ; les défis référencés par un retrait ne se suppriment jamais (purge, `_dev`) ; `testEnv` retire `WITHDRAWAL_LIMITER` ; l'E2E (`retrait.spec.ts`) approuve par le script, déclenche le cron par `GET /cdn-cgi/local/scheduled?cron=*/5+*+*+*+*` (wrangler dev n'horloge pas les crons) et attend `PAID` via le webhook du faux SasPay ; le 422 d'un code faux est attendu dans la console du navigateur.
- **Sécurité** : jamais de journal du code, des signatures, des clés ni des numéros en clair ; le front n'affiche jamais de motif d'échec (seulement `phase`) ; estimation de frais toujours libellée « environ ».

### Particularités des jeux (constatées en L6)

- **Envol** (`engine_type = crash`) : salle unique `CrashRoom` (Durable Object SQLite, nom `<slug>:main`), WebSocket `GET /api/games/:slug/ws` (Origin = `APP_ORIGIN`, session `ACTIVE`, jeu `live`, `GAME_LIMITER` ; ≤ 2 sockets par joueur, ≤ 5 messages/s et ≤ 1 Kio, sinon `1008` ; session invalide `4001`, socket remplacée `4000`). Logique dans `CrashRoomCore` (dépendances injectées : horloge, stockage, transport, SQL), testée avec une horloge simulée sur la vraie base. Tout l'état utile est en base ou dans le stockage du DO : une coupure est rattrapée (alarme, puis cron `*/5` `runGameJobs`).
- **Argent** : une mise = **une transaction** (`placeBet` : manche `FOR SHARE`, `BETTING` et `betting_ends_at > now()` à l'horloge de la base, `postEntry` mise, `INSERT bets`) ; un règlement = `settleBet` (`FOR UPDATE … WHERE status = 'PLACED'`, écriture puis `UPDATE`, même transaction) ; jamais de réseau dans la transaction. La maison peut passer en négatif, pas un joueur. Montants et multiplicateurs en entiers (`m100` = centièmes, courbe `floor(100·e^(rateMicro/1e6·t))`).
- **Équité vérifiable** : `commitment = SHA-256(graine)` publié avant les mises, graine révélée à `ENDED` (jamais avant, ni dans un log) ; `GET /api/games/:slug/rounds[/:id]` publics ; page `/verifier` qui recalcule avec le code partagé (`packages/shared/src/games/`, vecteurs `test-vectors/games.json`). **Simulation de 1 M de manches** dans les tests partagés.
- **Configuration** : `games.config` (mise 250 à 500 000, paiement max 5 000 000, RTP 9700 pb, plafond ×1 000, 10 s de mises, 5 s de fin, `rateMicro` 70) ; copiée dans chaque manche à l'ouverture ; aucune règle de jeu dans le front.
- **Encaissement** : jugé à l'instant de **réception** côté serveur, refusé tant que le multiplicateur ≤ ×1,00 (le front désactive le bouton jusqu'à ×1,01) ; confirmé au joueur seulement après l'écriture en base.
- **Pièges** : les tests qui touchent `games` restaurent par `UPDATE` (jamais `DELETE`, les manches référencent `games(id)`) ; l'E2E `envol.spec.ts` passe Envol `live` en SQL et le **remet à son statut d'origine**, approvisionne deux joueurs en SQL, et le gagnant rejoue jusqu'à 8 manches (résultat aléatoire) ; `formatXof` ajoute déjà « FCFA » ; `testEnv` retire `GAME_LIMITER`.
- **Surveillance** (journaux, alertes à brancher en I-07) : `round.exposure`, `bet.large_win`, `round.stalled`, `bet.settle_failed`.

### Particularités des jeux instantanés (constatées en L7)

- **Jeux** : `coinflip` (Pile ou Face, ×1,94), `dice` (Dés Duel, ×1,93, égalité ×1,00), `wheel` (La Roue, 50 segments), `mines` (Chasse au trésor, grille 5×5, 1/3/5/10 pièges). Mise 250 à 500 000 XOF, paiement max 5 000 000, RTP 97 % (tolérance 50 pb, 100 pb pour `mines`), tout dans `games.config` ; **aucune règle ni aucun nom de jeu dans le front** (`GET /api/games/:slug/rules` alimente les écrans).
- **Un pari = une transaction** (`placeInstantBet`, `apps/api/src/games/instant.ts`) : jeu relu, verrou `game_seeds FOR UPDATE`, rejeu par `(user, client_ref)` (`Idempotency-Key` UUID), mise (`postEntry`), `INSERT bets`, règlement par `settleBetIn(tx, …)`. `WON` = payé (égalité Dés = mise rendue) ; `LOST` sans écriture de gain. Mise maximale effective = `min(maxBet, ⌊maxPayout × 100 / ×max⌋)`, mise minimale relevée si un gain positif arrondirait à 0.
- **Équité** : paire de graines par joueur (`game_seeds`) ; graine serveur **dérivée** `HMAC-SHA256(GAME_SEED_KEY, "vinbet:v1:seed:<userId>:<index>")`, **jamais en base avant rotation** ; `POST /api/seeds/rotate` (idempotent via `rotation_key`) révèle l'ancienne graine ; `/verifier` → « Mes parties » recalcule dans le navigateur (`verifyInstantBet`, code partagé). **Secret `GAME_SEED_KEY`** (≥ 32 octets) : `wrangler secret put` en staging/production, exemple factice dans `.dev.vars.example`, valeur et sauvegarde `<a-completer>` (doc 14 § 10) ; sans elle, `seed.key_missing` et jeux indisponibles.
- **Chasse au trésor** : une partie ouverte par joueur et par jeu ; disposition des pièges recalculée à chaque action (jamais stockée ni renvoyée tant que la partie est ouverte) ; encaissement automatique au dernier palier possible ; abandon après `openTtlMs` (1 h) réglé par le cron `*/5` (`WON` au palier atteint, sinon `REFUNDED`) ; reprise après rechargement via `GET …/bets/open`.
- **Limiteurs** : `BET_LIMITER` (120/min par IP) sur paris, révélation, encaissement, graines ; les lectures passent par `READ_LIMITER` (120/min par IP, partagé avec `/api/me`) : une page de jeu fait ~6 lectures, l'E2E en tient compte (thèmes encre et indigo vérifiés dans les scénarios de jeu eux-mêmes, attente du quota au début du fichier).
- **Cache** : `apiRequest` n'autorise `cache: 'default'` que pour `/api/games` et `/api/games/<slug>` (regex exacte) ; `rules`, `bets`, `seeds/current` ne sont jamais cachés.
- **Pièges** : `bets_instant_complete` peut être violée dans `vinbet_test` après un `rollback` de la migration (paris sans graine) → `dbmate drop` + `up` sur la base de test ; `client_ref` est un UUID ; `validation_failed` = 400 ; `touched_at` ne recule jamais (`GREATEST`) ; les tests et l'E2E passent les jeux `live` temporairement et restaurent leur statut par `UPDATE` (jamais `DELETE`) ; E2E `zz-jeux-instantanes.spec.ts` (nommé `zz-` pour passer en dernier : il consomme le quota de lecture local, sinon `portefeuille` et `retrait` reçoivent des 429) : une seule connexion, `reducedMotion: 'reduce'` (pas d'animation), sélecteur `getByRole('status')` pour le résultat (une copie `sr-only` existe) ; `test/deposits.settle.test.ts` (`setTimeout(20)`) peut échouer sous forte charge, sans lien avec les jeux.
- **Surveillance** (alertes à brancher en I-07) : `bet.large_win` (≥ 1 000 000), `bet.expired`, `seed.rotated`, `game.config_invalid`, `seed.key_missing`.

## Règles non négociables

**Argent**
- Montants en **entiers XOF** (`bigint` en base). Aucun flottant. Conversion en `"5000.00"` uniquement dans `providers/saspay`.
- Seul `postEntry()` (module `wallet`) écrit dans le grand livre. Écritures en ajout seulement, `balance >= 0`.
- **Aucun crédit ni débit définitif sans `GET …/verify/` à `SUCCESS`.** Un webhook n'est qu'un signal.
- `Idempotency-Key` = notre ID d'intention, sur chaque appel softpay ou payout. Un consommateur de file est toujours idempotent.
- Résultats de jeu calculés **uniquement côté serveur**.

**Sécurité**
- Secrets : uniquement via `wrangler secret`, `.dev.vars` (ignoré par Git) ou l'`EnvironmentFile` du relais. Jamais dans le code, les logs, le front ou Git.
- La clé SasPay **PAYIN** vit dans le Worker, la clé **PAYOUT** **uniquement** dans le relais.
- Toute entrée est validée par un schéma Valibot. SQL **paramétré** uniquement.
- Webhooks : HMAC-SHA256 sur `"{timestamp}.{corps brut}"`, tolérance de 300 s, comparaison en temps constant.
- Jamais de cache pour `/api/*` (sauf `GET /api/games`) : `no-store` côté serveur, `NetworkOnly` dans le Service Worker.
- Ne jamais logguer : OTP, jetons, clés, cookies, signatures. Numéros masqués (`maskPhone`).
- Les routes `src/dev/*` n'existent qu'en `APP_ENV=local`.

**Produit**
- Seuls **7 pays** : BF, CI, BJ, TG, SN, ML, NE. Source unique : `packages/shared/src/countries.ts`. Jamais de liste dupliquée.
- **Aucun contenu juridique** à rédiger : seulement des emplacements (doc 15, lot L8).
- Textes d'interface en français via `apps/web/src/lib/i18n/fr.ts`. Couleurs via les variables `--vb-*` uniquement.
- Ne jamais inventer un endpoint, un champ ou un statut SasPay : se référer à `docs/vendor/saspay/` (copiée en L4) ou à `https://docs.saspay.me/llms.txt`.

## Définition de « terminé »

Une tâche est terminée si :
- le lint, le typecheck et les tests passent localement et en CI ;
- un test couvre chaque critère d'acceptation concerné ;
- la migration est fournie (avec sa section `down`) si le schéma change ;
- aucun secret ni texte en dur n'a été ajouté ;
- les docs et ce fichier sont à jour ;
- les commits sont en français, à l'impératif.

En cas de doute sur une règle métier : **demander**, ne pas inventer. Pour une décision du doc 01 qui bloque : section « Remises en question » du doc 01, puis attendre la validation.
