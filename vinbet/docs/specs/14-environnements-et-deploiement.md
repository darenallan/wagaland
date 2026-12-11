# 14 — Environnements, configuration et déploiement

> **Statut :** validé · les informations d'infrastructure pas encore créées sont listées au **§ 10** · **Lots :** L0 pour la base, enrichi à chaque lot.
> **Rappel :** tout le code vit dans `vinbet/`. Seule exception (validée, DF-35) : les workflows `.github/workflows/vinbet-*.yml` à la racine, seul emplacement que GitHub lit (cf. § 6).

## 1. Les trois environnements

| | **local** | **staging** | **production** |
|---|---|---|---|
| Worker | `wrangler dev` (port 8787) + `vite dev` (port 5173, proxy `/api` → 8787) | `vinbet-staging` | `vinbet` |
| Domaine | `http://localhost:5173` | `staging.<domaine>` | `<domaine>` |
| Base | PostgreSQL 17 en Docker | Projet Supabase **staging** | Projet Supabase **prod** (plan payant) |
| SasPay | `tools/fake-saspay` (port 8788) | **Sandbox** (`https://sandbox-api.saspay.me/api/v1`, compte sandbox séparé, `sk_test_…`) | **Live** (`https://api.saspay.me/api/v1`, `sk_live_…`) |
| SMS OTP | Faux : code dans les logs locaux | Vrai fournisseur, **numéros de test autorisés seulement** | Vrai fournisseur |
| Turnstile | Clés de test Cloudflare (toujours valides) | Vraies clés (site staging) | Vraies clés (site prod) |
| Relais de payout | Faux relais intégré à `fake-saspay` | VPS staging **ou** même VPS avec une instance séparée (clé sandbox) | VPS prod, IP whitelistée chez SasPay Live |
| `APP_ENV` | `local` | `staging` | `production` |

Règles :
- **Jamais de données réelles hors production.** Pas de copie de la base prod vers staging ou local.
- Les routes `apps/api/src/dev/*` (ex. `GET /api/_dev/last-otp`) sont montées **seulement si `APP_ENV === "local"`**. Un test vérifie qu'elles répondent 404 avec `APP_ENV=staging` et `production`.
- Version PostgreSQL locale = **même version majeure** que les projets Supabase (17 par défaut ; à aligner quand les projets seront créés, § 10).
- Staging peut tourner sur un projet Supabase gratuit **si** une mise en pause occasionnelle est acceptable. Sinon, plan payant. *Décision au porteur du projet (§ 10) ; aucune incidence sur le code.*

## 2. Installation locale (objectif : opérationnel en moins de 10 minutes)

Prérequis : Node 24 LTS (`.nvmrc`, **npm 11 requis** : npm 10 plante sur l'arbre de Vitest 4), Docker, Go (dernière stable, ≥ 1.24) pour le relais, `dbmate` (installé via npm en dépendance de dev). Sans daemon Docker (sessions cloud) : `tools/scripts/pg-local.sh start`.

```bash
cd vinbet
cp .env.example .env                     # URL de la base locale, ports
cp apps/api/.dev.vars.example apps/api/.dev.vars   # secrets FACTICES de dev
docker compose up -d db                  # PostgreSQL local sur 5432
npm ci
npm run db:migrate                       # dbmate up
npm run db:seed                          # 5 jeux + comptes de test
npm run dev                              # vite (5173) + wrangler dev (8787) [+ fake-saspay (8788) dès L4]
# → http://localhost:5173
```

Scripts npm racine à fournir en L0 :

| Script | Effet |
|---|---|
| `dev` | lance web, api (et fake-saspay dès L4) en parallèle |
| `build` | build du web puis vérification du bundle de l'API |
| `lint` / `format` / `typecheck` | ESLint, Prettier, `tsc --noEmit` sur tous les workspaces |
| `test` | tests unitaires et d'intégration (base de test dédiée `vinbet_test`) |
| `test:e2e` | Playwright contre `wrangler dev` + build du web |
| `db:migrate` / `db:rollback` / `db:new <nom>` / `db:seed` / `db:reset` | dbmate + seed |
| `check:invariants` | contrôle des invariants du grand livre (dès L3) |

## 3. Configuration du Worker (`apps/api/wrangler.jsonc`, cible)

Ce fichier s'enrichit **lot par lot** : chaque binding n'apparaît qu'avec le lot qui l'utilise. Attention : dans Wrangler, les bindings **ne sont pas hérités** par `env.staging` et `env.production` et doivent y être répétés.

```jsonc
{
  "name": "vinbet",
  "main": "src/index.ts",
  "compatibility_date": "2026-12-01",
  "compatibility_flags": ["nodejs_compat"],
  "observability": { "enabled": true },
  "placement": { "mode": "smart" },                       // rapproche le Worker de la base

  // PWA servie par le même Worker ; le Worker passe en premier sur /api/* ET sur les pages HTML
  // (attribution du thème A/B côté serveur, DF-34). Les fichiers fingerprintés (/_app/*), icônes,
  // thèmes et manifeste sont servis directement, sans invoquer le Worker.
  // Écart L0 par rapport à la cible initiale ["/api/*"] : sans cela le Worker ne verrait jamais le HTML.
  "assets": {
    "directory": "../web/build",
    "binding": "ASSETS",
    "not_found_handling": "single-page-application",
    "run_worker_first": ["/*", "!/_app/*", "!/icons/*", "!/themes/*", "!/manifest.webmanifest", "!/favicon.ico", "!/robots.txt"]
  },

  // L0
  "hyperdrive": [
    { "binding": "HYPERDRIVE", "id": "<id-local-ignoré>",
      "localConnectionString": "postgres://vinbet:vinbet@localhost:5432/vinbet" }
  ],

  // L4-L5
  "queues": {
    "producers": [
      { "binding": "WEBHOOK_QUEUE", "queue": "vinbet-saspay-webhooks" },
      { "binding": "PAYOUT_QUEUE",  "queue": "vinbet-payout-orders" }
    ],
    "consumers": [
      { "queue": "vinbet-saspay-webhooks", "max_batch_size": 10, "max_retries": 10, "dead_letter_queue": "vinbet-dlq" },
      { "queue": "vinbet-payout-orders",   "max_batch_size": 1,  "max_retries": 6,  "dead_letter_queue": "vinbet-dlq" }   // 6 reprises espacées (10 s à 30 min, doc 08 § 16), puis UNKNOWN
    ]
  },

  // L0 : limitation de débit de /api/health (30 requêtes / 60 s par IP)
  // (le dépôt réel liste aussi AUTH/READ/WEBHOOK/DEPOSIT_LIMITER ; L5 ajoute WITHDRAWAL_LIMITER : namespace 1006, 30 req / 60 s par IP)
  "ratelimits": [{ "name": "HEALTH_LIMITER", "namespace_id": "1001", "simple": { "limit": 30, "period": 60 } }],

  // L0 (santé), L4 (réconciliation)
  "triggers": { "crons": ["*/5 * * * *", "0 * * * *", "0 3 * * *"] },

  // L6
  "durable_objects": { "bindings": [ { "name": "CRASH_ROOM", "class_name": "CrashRoom" } ] },
  "migrations": [ { "tag": "v1", "new_sqlite_classes": ["CrashRoom"] } ],

  "vars": {
    "APP_ENV": "local",
    "APP_ORIGIN": "http://localhost:5173",
    "LOG_LEVEL": "debug",
    "SMS_PROVIDER": "fake",
    "SASPAY_BASE_URL": "http://localhost:8788/api/v1",
    "PAYOUT_RELAY_URL": "http://localhost:8788/relay",
    // L5 : seuils non secrets (doc 08 § 16) ; WITHDRAWALS_PAUSED = interrupteur d'urgence
    "WITHDRAWAL_AUTO_APPROVE_MAX": "50000",
    "WITHDRAWAL_AUTO_APPROVE_DAILY_MAX": "100000",
    "WITHDRAWALS_PAUSED": "false"
  },

  "env": {
    "staging":    { "name": "vinbet-staging", "vars": { "APP_ENV": "staging",    "...": "..." } /* + tous les bindings */ },
    "production": { "name": "vinbet",         "vars": { "APP_ENV": "production", "...": "..." } /* + tous les bindings */ }
  }
}
```

Tâches planifiées :

| Cron | Rôle | Lot |
|---|---|---|
| `*/5 * * * *` | Contrôle de santé interne (`SELECT 1`, log `error` si échec) ; réconciliation des dépôts (L4, doc 08 § 8 : `PENDING` de plus de 3 min via `/verify/`, expiration à 1 h, rejeu des `INITIATING`, `EXPIRED` récents) et des retraits `PENDING` (L5) | L0 / L4 |
| `0 * * * *` | Purge des OTP et sessions expirés (L1) et des `webhook_events` de plus de 90 jours (L4). *L'expiration des dépôts `PENDING` se fait dans la tâche `*/5` (1 h, doc 08 § 1), plus fine que l'ancienne version « 24 h » de ce document.* | L1 / L4 |
| `0 3 * * *` | Rapprochement quotidien avec `GET /transactions/` de SasPay + vérification des invariants du grand livre, rapport en cas d'écart | L4 |


> **L6 (validé le 8/12/2026) :** le binding `CRASH_ROOM` et la migration Durable Object `v1` ci-dessus sont **créés en L6** (classe `CrashRoom`, SQLite). Ajouts : limiteur `GAME_LIMITER` (namespace `1007`, 30 ouvertures de WebSocket / 60 s par IP) ; cron `*/5` : rattrapage des paris et manches d'Envol (doc 09 § 8) ; CSP `connect-src` + origine WebSocket ; en `wrangler dev`, les Durable Objects sont émulés localement (aucune ressource Cloudflare requise). Aucun nouveau secret.
>
> **L7 (⏳ soumis le 11/12/2026, en attente de validation) :** nouveau secret `GAME_SEED_KEY` (≥ 32 octets aléatoires ; `wrangler secret put GAME_SEED_KEY` en staging/production, exemple **factice** dans `.dev.vars.example`) — valeur et emplacement de sauvegarde : `<a-completer>` (à ajouter au § 10) ; nouveau limiteur `BET_LIMITER` (namespace `1008`, 120 requêtes / 60 s par IP, routes `/api/games/:slug/bets*` et `/api/seeds*`) ; le cron `*/5` (`runGameJobs`) règle aussi les parties `mines` abandonnées (`openTtlMs`, doc 10/chasse-au-tresor § 2). Aucune nouvelle ressource Cloudflare (pas de Durable Object pour les jeux instantanés : un pari = une transaction SQL, doc 09 § 14.3).

## 4. Variables et secrets

**Variables** (non secrètes, dans `wrangler.jsonc`) : `APP_ENV`, `APP_ORIGIN`, `LOG_LEVEL`, `APP_VERSION` (SHA du commit, injecté au déploiement), `THEME_AB` (`on`/`off` : interrupteur d'arrêt de l'A/B des thèmes), `SMS_PROVIDER`, `SASPAY_BASE_URL`, `SASPAY_CUSTOMER_EMAIL_DOMAIN` (domaine de l'e-mail technique exigé par SasPay, doc 08 § 5.1 ; `vinbet.test` en local, `<a-completer>` ailleurs, I-14), `PAYOUT_RELAY_URL`, `TURNSTILE_SITE_KEY` (aussi injectée au build du web en `PUBLIC_TURNSTILE_SITE_KEY`).

**Secrets du Worker** (`wrangler secret put <NOM> --env <env>` ; en local dans `apps/api/.dev.vars`, ignoré par Git) :

| Secret | Usage | Lot |
|---|---|---|
| `OTP_PEPPER` | HMAC des codes OTP | L1 |
| `TURNSTILE_SECRET_KEY` | Vérification Turnstile | L1 |
| `SMS_PROVIDER_API_KEY` | Envoi des SMS | L1 |
| `SASPAY_PAYIN_KEY` | Clé SasPay de scope **PAYIN** uniquement | L4 |
| `SASPAY_WEBHOOK_SECRET` | Vérification des webhooks (affiché **une seule fois** par SasPay : le copier immédiatement) | L4 |
| `SASPAY_WEBHOOK_SECRET_PREVIOUS` | *(optionnel, rotation uniquement)* ancien secret de webhook, accepté en plus du courant le temps de la bascule | L4 |
| `PAYOUT_ORDER_HMAC_KEY` | Signature des ordres de payout (partagé avec le relais) | L5 |
| `PAYOUT_RELAY_ACCESS_CLIENT_ID` / `PAYOUT_RELAY_ACCESS_CLIENT_SECRET` | Jeton de service Cloudflare Access pour joindre le relais | L5 |

**Relais de payout** (fichier `/etc/vinbet/payout-relay.env`, droits `0600`, propriétaire root) : `SASPAY_BASE_URL`, `SASPAY_PAYOUT_KEY` (scope **PAYOUT** uniquement), `PAYOUT_ORDER_HMAC_KEY`, `LISTEN_ADDR=127.0.0.1:8080`, `ALLOWED_COUNTRIES=BF,CI,BJ,TG,SN,ML,NE`, `MAX_ORDER_AMOUNT`, `MAX_DAILY_AMOUNT`.

Clés de test Turnstile (local et tests automatisés uniquement) : site key `1x00000000000000000000AA`, secret `1x0000000000000000000000000000000AA` (toujours valides).

Règles : un secret différent **par environnement** ; rotation documentée (OTP_PEPPER : la rotation invalide les OTP en cours, ce qui est acceptable) ; aucun secret dans Git, les logs, les messages d'erreur ou le front.

## 5. Base de données (Supabase)

1. Créer les projets **staging** et **prod** dans la région UE la plus proche (mesurer la latence depuis l'Afrique de l'Ouest avant de figer).
2. **Désactiver la Data API** (PostgREST) et ne jamais utiliser les clés `anon`/`service_role` dans l'application.
3. Créer un rôle applicatif `vinbet_app` (LOGIN, sans SUPERUSER, sans CREATE sur le schéma) ; les migrations tournent avec un rôle distinct `vinbet_migrator`.
4. Créer la configuration Hyperdrive avec les identifiants `vinbet_app` :
   ```bash
   npx wrangler hyperdrive create vinbet-db-staging --connection-string="postgres://vinbet_app:***@<hôte>:5432/postgres"
   ```
   *À compléter (§ 10) :* quelle chaîne Supabase utiliser avec Hyperdrive (connexion directe ou *session pooler* en IPv4). **Pas** le *transaction pooler* (port 6543) : Hyperdrive fait déjà le pooling.
5. Sauvegardes : sauvegardes quotidiennes Supabase (plan payant) + `pg_dump` chiffré hebdomadaire vers un stockage séparé (R2). **Test de restauration mensuel** sur une base jetable.
6. **Pas de programme de « réveil »** : le plan payant ne se met pas en pause. La surveillance est assurée par le § 7.

Migrations en staging et prod : exécutées par le CI **avant** le déploiement du Worker, avec `dbmate --url "$DATABASE_URL_MIGRATOR" up`. Elles doivent être **rétrocompatibles** avec la version du Worker encore en ligne (ajouter, déployer, puis supprimer dans un lot ultérieur).

## 6. CI/CD (GitHub Actions)

> Les workflows sont placés à la **racine** (`.github/workflows/vinbet-*.yml`), seul endroit lu par GitHub. C'est l'exception **validée** à la règle « tout dans `vinbet/` » (DF-35, inscrite dans le `CLAUDE.md` racine). Chaque workflow filtre sur `paths: ["vinbet/**"]` et travaille avec `working-directory: vinbet`. Tant que les comptes Cloudflare et Supabase n'existent pas (§ 10), seul `vinbet-ci.yml` est actif ; les workflows de déploiement sont créés désactivés.

| Workflow | Déclencheur | Étapes |
|---|---|---|
| `vinbet-ci.yml` | push et PR touchant `vinbet/**` | `npm ci` → lint → typecheck → tests (service PostgreSQL 17) → build web → `dbmate up && dbmate rollback && dbmate up` sur base vierge → job Go : `go vet`, `staticcheck`, `go test -race` |
| `vinbet-deploy-staging.yml` | merge sur la branche principale | CI vert → migrations staging → `wrangler deploy --env staging` → test de fumée `GET /api/health` |
| `vinbet-deploy-prod.yml` | manuel (`workflow_dispatch`) avec environnement GitHub protégé (approbation requise) | migrations prod → `wrangler deploy --env production` → test de fumée → étiquette de version |

Secrets GitHub : `CLOUDFLARE_API_TOKEN` (droits limités : Workers, Queues, Hyperdrive du compte), `CLOUDFLARE_ACCOUNT_ID`, `DATABASE_URL_MIGRATOR_STAGING`, `DATABASE_URL_MIGRATOR_PROD`.

Retour arrière : `wrangler rollback` pour le Worker. Une migration n'est jamais annulée en prod sans procédure écrite : on corrige en avançant.

## 7. Santé, surveillance et alertes

- `GET /api/health` (public, limité en débit) renvoie `200 {"status":"ok","db":"ok","version":"<sha>"}` ou `503 {"status":"degraded","db":"down"}`. **Aucun détail interne** (pas de message d'erreur SQL, pas d'hôte).
- Un **moniteur externe** (service d'uptime à choisir) appelle `/api/health` toutes les 5 min et alerte par email ou SMS après 2 échecs consécutifs.
- Logs Workers (observabilité activée) ; tout log `error` en production déclenche une alerte (Logpush ou alerte du tableau de bord ; mécanisme précisé au lot L9).
- Alertes métier (dès L4/L5) : file d'erreurs (DLQ) non vide, écart de rapprochement quotidien, invariant du grand livre violé, solde marchand SasPay d'un pays sous le seuil, pic d'envois d'OTP (SMS pumping).

## 8. Relais de payout (VPS)

VPS Debian stable, petite taille (1 vCPU, 1 Go), IP publique **fixe** à déclarer dans la whitelist SasPay. **Aucun port entrant.**

```bash
# Pare-feu : rien n'entre
sudo apt-get update && sudo apt-get install -y ufw unattended-upgrades
sudo ufw default deny incoming && sudo ufw default allow outgoing
sudo ufw allow from <IP_ADMIN>/32 to any port 22 proto tcp   # ou SSH via Cloudflare Tunnel uniquement
sudo ufw enable
sudo dpkg-reconfigure -plow unattended-upgrades

# SSH : clés uniquement
sudo sed -i 's/^#\?PasswordAuthentication.*/PasswordAuthentication no/; s/^#\?PermitRootLogin.*/PermitRootLogin no/' /etc/ssh/sshd_config
sudo systemctl reload ssh

# Binaire (build statique depuis le CI ou un poste de dev)
CGO_ENABLED=0 GOOS=linux GOARCH=amd64 go build -trimpath -ldflags="-s -w" -o payout-relay ./cmd/payout-relay
sudo install -m 0755 payout-relay /usr/local/bin/payout-relay

# Tunnel sortant vers Cloudflare (le relais écoute uniquement sur 127.0.0.1:8080)
cloudflared tunnel login
cloudflared tunnel create vinbet-payout-relay
cloudflared tunnel route dns vinbet-payout-relay payout-relay.<domaine>
# → protéger payout-relay.<domaine> par une application Cloudflare Access, politique « Service Auth » (jeton de service)

# IP à déclarer chez SasPay
curl -s https://api.ipify.org
```

Unité systemd durcie (`apps/payout-relay/deploy/payout-relay.service`) :

```ini
[Unit]
Description=VinBet payout relay
After=network-online.target
Wants=network-online.target

[Service]
ExecStart=/usr/local/bin/payout-relay
EnvironmentFile=/etc/vinbet/payout-relay.env
DynamicUser=yes
StateDirectory=vinbet-payout-relay   # journal des ordres (doc 08 § 21), seul dossier inscriptible ; sauvegardé
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
PrivateDevices=yes
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectControlGroups=yes
RestrictAddressFamilies=AF_INET AF_INET6
MemoryDenyWriteExecute=yes
LockPersonality=yes
CapabilityBoundingSet=
Restart=on-failure
RestartSec=5

[Install]
WantedBy=multi-user.target
```

Le Worker appelle le relais avec les en-têtes `CF-Access-Client-Id` et `CF-Access-Client-Secret`, plus l'ordre signé (HMAC, avec expiration). Le relais revérifie la signature, l'expiration, le pays et les plafonds avant d'appeler SasPay. Protocole, contrôles, journal local et réponses : **doc 08 §§ 21 et 22**. En local, le contrat est tenu par un faux relais intégré à `tools/fake-saspay` (`PAYOUT_RELAY_URL=http://localhost:8788/relay`, signature identique) ; le relais Go est testé séparément (tests unitaires, vecteurs de signature partagés, intégration contre le faux SasPay).

## 9. Critères d'acceptation (fin de L0)

- Un clone propre suivi du § 2 donne une page d'accueil sur `localhost:5173` et `GET /api/health` → `200 {"status":"ok","db":"ok"}`.
- Base arrêtée (`docker compose stop db`) → `/api/health` répond `503` sans fuite d'information, et un log `error` est émis.
- Le CI est vert sur une PR triviale ; il échoue sur une erreur de lint, de type, de test ou de migration.
- *Dès que les informations du § 10 sont fournies :* `wrangler deploy --env staging` publie l'application sur `staging.<domaine>` et le test de fumée passe. Sans ces informations, L0 est considéré comme terminé **en local + CI**.
- Aucune route `/_dev/` n'est accessible hors `APP_ENV=local` (test automatisé).

## 10. Informations à compléter

> Rien de tout cela n'est encore créé (point au 6/12/2026). **Le développement local n'en dépend pas** : L0 à L3 peuvent avancer entièrement en local + CI.
> Règle pour Claude Code : **ne jamais inventer ces valeurs**. Utiliser un placeholder `<a-completer>`, le signaler dans le récapitulatif de fin de lot, et remplir ce tableau quand le porteur du projet fournit l'information.

| # | Information | Où elle sert | Nécessaire pour | Statut |
|---|---|---|---|---|
| I-01 | Nom de domaine (prod et `staging.`) | `APP_ORIGIN`, CSP, cookies, Turnstile, tunnel du relais | Déploiement staging (fin L0) | **prod : `vinbet.vinvest.win` (fourni le 7/12/2026)** ; staging : à confirmer (convention du doc 14 : `staging.<domaine>`) ; zone DNS `vinvest.win` à rattacher à Cloudflare |
| I-02 | Compte Cloudflare : Account ID + jeton d'API pour le CI (droits limités) | `wrangler deploy`, secrets GitHub | Déploiement staging (fin L0) | à compléter |
| I-03 | Projets Supabase staging et prod : région, version majeure PostgreSQL, plan du staging (gratuit ou payant) | Base, Docker local aligné | Déploiement staging (fin L0) | à compléter |
| I-04 | Chaîne de connexion Supabase pour Hyperdrive (connexion directe ou *session pooler* IPv4, **pas** le port 6543) + identifiants des configurations Hyperdrive | `wrangler.jsonc` (`hyperdrive[].id`) | Déploiement staging (fin L0) | à compléter |
| I-05 | Confirmation sur la page tarifaire Supabase : pas de mise en pause en plan payant | DF-14 (aucun programme de réveil) | À la souscription | à vérifier |
| I-06 | URL de connexion du rôle `vinbet_migrator` (staging, prod) | Secrets GitHub `DATABASE_URL_MIGRATOR_*` | Déploiement staging (fin L0) | à compléter |
| I-07 | Service de surveillance d'uptime + canal d'alerte (email, SMS, messagerie) | § 7 | Fin L0 (staging), indispensable en L9 | à compléter |
| I-08 | Fournisseur SMS + clé d'API + numéros de test autorisés | `SMS_PROVIDER`, `SMS_PROVIDER_API_KEY` | L1 en staging | à compléter |
| I-09 | Clés Turnstile staging et prod | `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY` | L1 en staging | à compléter |
| I-10 | Compte SasPay **sandbox** : clé `sk_test_` scope PAYIN, webhook créé dans le dashboard, secret de signature | `SASPAY_PAYIN_KEY`, `SASPAY_WEBHOOK_SECRET` | L4 en staging | à compléter |
| I-11 | Clé SasPay sandbox scope PAYOUT + VPS (fournisseur, IP fixe) + IP déclarée dans la whitelist SasPay | Relais de payout | L5 en staging | à compléter |
| I-12 | Compte SasPay **Live** : clés PAYIN et PAYOUT, webhook prod, IP du VPS prod whitelistée | Production | Avant la mise en production | à compléter |
| I-13 | Stockage des sauvegardes `pg_dump` (bucket R2) | § 5 | L9 | à compléter |
| I-14 | **Domaine** de l'adresse e-mail technique exigée par SasPay pour chaque paiement (`u-<uuid>@<domaine>`) ; aucun e-mail n'y est envoyé par VinBet | `SASPAY_CUSTOMER_EMAIL_DOMAIN` | L4 en staging | **`vinvest.win` (fourni le 7/12/2026)** |

