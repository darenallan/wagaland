# 02 — Structure du dépôt et conventions de code

> **Statut :** validé · **Lot :** mis en place en L0, appliqué partout ensuite.

## 1. Arborescence cible (tout est sous `vinbet/`)

```
vinbet/
├── CLAUDE.md                      # mémoire projet (lue à chaque session)
├── package.json                   # npm workspaces : apps/*, packages/*, tools/*
├── tsconfig.base.json             # strict, ESM, cible ES2022
├── eslint.config.js · .prettierrc · .prettierignore
├── docker-compose.yml             # Postgres local (+ outils de dev)
├── .env.example                   # variables locales, SANS secret réel
│
├── apps/
│   ├── api/                       # Worker Cloudflare : API Hono + service des assets du front
│   │   ├── wrangler.jsonc
│   │   ├── src/
│   │   │   ├── index.ts           # point d'entrée : fetch, queue, scheduled
│   │   │   ├── app.ts             # construction Hono, middlewares globaux
│   │   │   ├── env.ts             # type Env (bindings, secrets, vars)
│   │   │   ├── lib/               # db, logger, errors, security-headers, rate-limit, crypto
│   │   │   ├── modules/
│   │   │   │   ├── health/
│   │   │   │   ├── auth/          # routes.ts · service.ts · repo.ts · schemas.ts · *.test.ts
│   │   │   │   ├── catalog/
│   │   │   │   ├── wallet/        # grand livre : postEntry()
│   │   │   │   ├── payments/      # dépôts, retraits, webhooks, réconciliation
│   │   │   │   ├── games/         # socle + engines/<engine_type>/ + durable objects
│   │   │   │   └── admin/
│   │   │   ├── providers/         # adaptateurs externes : saspay/, sms/, turnstile/
│   │   │   ├── jobs/              # consommateurs de file, tâches cron
│   │   │   └── dev/               # routes réservées à APP_ENV=local (jamais en prod)
│   │   └── test/                  # helpers, fixtures, setup de base de test
│   │
│   ├── web/                       # PWA SvelteKit (SPA, adapter-static)
│   │   ├── vite.config.ts         # config SvelteKit 3 (adapter, CSP) : plus de svelte.config.js
│   │   ├── src/
│   │   │   ├── routes/            # pages (/, /connexion, /jeux/[slug], /caisse/..., /admin/...)
│   │   │   ├── lib/
│   │   │   │   ├── api/           # client HTTP typé (unique point d'appel de l'API)
│   │   │   │   ├── components/    # composants UI génériques
│   │   │   │   ├── engines/       # modules front par engine_type (import dynamique)
│   │   │   │   ├── i18n/fr.ts     # TOUS les textes de l'interface
│   │   │   │   └── stores/
│   │   │   ├── service-worker.ts
│   │   │   └── app.html
│   │   └── static/                # manifest, icônes (copiées depuis brand/logo/dist)
│   │
│   └── payout-relay/              # Go : relais de payout (IP fixe)
│       ├── go.mod
│       ├── cmd/payout-relay/main.go
│       ├── internal/{order,saspay,server}/
│       └── deploy/                # unité systemd, config cloudflared (modèles)
│
├── packages/
│   └── shared/                    # code TS partagé front + API, SANS dépendance Worker ou DOM
│       └── src/
│           ├── countries.ts       # référentiel pays (doc 03)
│           ├── phone.ts           # validation des numéros (L1)
│           ├── money.ts           # helpers d'entiers XOF, formatage
│           ├── errors.ts          # catalogue des codes d'erreur
│           └── schemas/           # schémas Valibot des requêtes et réponses
│
├── tools/
│   ├── fake-saspay/               # faux SasPay local (L4) : endpoints utilisés + numéros magiques + webhooks signés
│   └── scripts/                   # utilitaires (seed, vérification d'invariants…)
│
├── db/
│   ├── migrations/                # dbmate : AAAAMMJJHHMMSS_nom.sql (-- migrate:up / -- migrate:down)
│   └── seed/                      # données de dev (5 jeux, comptes de test)
│
├── docs/
│   ├── architecture/              # 01 architecture, 02 liste des documents de cadrage
│   ├── specs/                     # docs de cadrage numérotés (01, 02, 03, 14, 17, puis au fil des lots)
│   ├── vendor/saspay/             # copie locale de la doc SasPay (L4)
│   └── brand/                     # existant
├── brand/  · themes/              # existant : logos, tokens CSS, démos
```

Règles :
- **Dépendances entre dossiers** : `apps/*` peuvent importer `packages/shared` ; `packages/shared` n'importe **rien** des apps ; `apps/web` n'importe **jamais** `apps/api` (seuls les types et schémas partagés passent par `shared`).
- **Un module API** = `routes.ts` (HTTP seulement : parse, appelle le service, sérialise) + `service.ts` (règles métier) + `repo.ts` (SQL) + `schemas.ts` + tests à côté. Le SQL n'apparaît **que** dans les `repo.ts` et dans `wallet/ledger.ts`.
- Les **appels sortants** (SasPay, SMS, Turnstile) passent **uniquement** par `providers/`, derrière une interface, avec une implémentation factice pour les tests.

## 2. Langues

| Élément | Langue |
|---|---|
| Identifiants de code (variables, fonctions, tables, colonnes, routes API) | **anglais** |
| Commentaires, docs, messages de commit | **français** |
| Textes d'interface | **français**, uniquement via `lib/i18n/fr.ts` (aucun texte en dur dans les composants) |
| Codes d'erreur API | anglais, `snake_case` (`otp_invalid`) |

## 3. TypeScript

- `strict: true`, `noUncheckedIndexedAccess: true`, `exactOptionalPropertyTypes: true`. Pas de `any` (`unknown` + validation). Pas de `@ts-ignore` sans commentaire justificatif.
- ESM uniquement. Imports relatifs **avec l'extension** (`./money.ts`, option `allowImportingTsExtensions`) dans un module ; `@vinbet/shared` pour le partagé ; dans `apps/web`, `#lib/…` (SvelteKit 3 a supprimé `$lib`).
- Nommage : `camelCase` (variables, fonctions), `PascalCase` (types, classes, composants Svelte), `SCREAMING_SNAKE_CASE` (constantes globales), fichiers en `kebab-case.ts`.
- Pas d'exceptions pour le flux métier attendu : les services renvoient un résultat typé ou lèvent une `AppError` (cf. § 5). Les erreurs inattendues remontent au gestionnaire global.
- Formatage Prettier, lint ESLint (flat config, plugins `typescript-eslint` et `svelte`). Le CI échoue sur tout avertissement.

## 4. Base de données

- Tables au pluriel en `snake_case` (`users`, `ledger_entries`), clés primaires `id uuid DEFAULT gen_random_uuid()`, `created_at`/`updated_at timestamptz NOT NULL DEFAULT now()`.
- Montants : `bigint`, avec une colonne `currency char(3)` à côté. Statuts : `enum` PostgreSQL ou `text` + `CHECK`.
- **Requêtes paramétrées uniquement** (gabarits `sql\`…\`` de postgres.js) ; concaténation de SQL interdite. `sql.unsafe` est interdit hors migrations.
- postgres.js renvoie les `bigint` en chaîne : configurer un parseur qui convertit en `number` **et lève une erreur** au-delà de `Number.MAX_SAFE_INTEGER`.
- Transactions : `sql.begin(...)` ; verrouiller les comptes du grand livre **par ordre croissant d'`id`** (pas d'interblocage).
- Chaque migration a sa section `-- migrate:down`, sauf exception justifiée en commentaire.

## 5. API HTTP

- Préfixe `/api`, ressources au pluriel, JSON uniquement (`Content-Type: application/json; charset=utf-8`).
- **Succès** : la ressource directement, sans enveloppe (`{ "id": "...", "status": "PENDING" }`). Listes : `{ "items": [...], "nextCursor": "..." | null }`.
- **Erreur** (format unique) :
  ```json
  { "error": { "code": "otp_invalid", "message": "Code incorrect. Il vous reste 3 essais.", "details": { "attemptsLeft": 3 } } }
  ```
  `code` est stable, testable, listé dans `packages/shared/src/errors.ts`. `message` est en français, affichable à l'utilisateur, sans détail technique. Les statuts HTTP suivent leur sens : 400 validation, 401 non authentifié, 403 interdit, 404, 409 conflit d'état, 422 règle métier, 429 quota, 500.
- Chaque réponse porte un en-tête `X-Request-Id` (généré ou repris de `cf-ray`), aussi présent dans les logs.
- Toute mutation (`POST`, `PUT`, `PATCH`, `DELETE`) exige une session valide (sauf les routes d'auth et le webhook) **et** un en-tête `Origin` égal à l'origine du site (anti-CSRF).
- Les mutations qui créent une intention d'argent (`POST /api/deposits`, `POST /api/withdrawals`, mises) exigent un en-tête `Idempotency-Key` (UUID généré par le client).
- `Cache-Control: no-store` par défaut sur `/api/*` ; dérogations explicites (catalogue public) listées dans le contrat d'API.

## 6. Journalisation

- Logs JSON, une ligne par événement : `{ level, msg, requestId, route, userId?, durationMs?, ... }` via `lib/logger.ts`. Pas de `console.log` direct dans le code applicatif.
- **Jamais dans les logs** : codes OTP (sauf le faux SMS en `APP_ENV=local`), jetons de session, clés API, secrets, en-têtes `Authorization`/`Cookie`, signatures de webhook, corps de requêtes SasPay complets.
- Numéros masqués : `+226•••••456` (helper `maskPhone`). Montants et identifiants internes autorisés.
- Niveaux : `debug` (local seulement), `info` (événement métier), `warn` (anomalie récupérée), `error` (à investiguer, déclenche une alerte en prod).

## 7. Front (Svelte)

- Composants petits et typés (`<script lang="ts">`), runes Svelte 5 (`$state`, `$derived`, `$props`).
- **Tous les appels API passent par `lib/api/client.ts`** (gestion des erreurs `{error}`, de l'`Idempotency-Key` et de la redirection vers `/connexion` sur 401).
- Styles : uniquement les variables `--vb-*` de `themes/themes.css` et `themes/surface-light.css`. Aucune couleur en dur.
- Accessibilité minimale : libellés reliés aux champs, focus visible, cibles tactiles ≥ 44 px, contraste conforme aux docs de marque.
- Aucun calcul de solde ni de résultat de jeu dans le front : il **affiche** ce que l'API renvoie.

## 8. Go (relais de payout)

- Bibliothèque standard d'abord (`net/http`, `crypto/hmac`, `log/slog`). Une dépendance externe doit être justifiée dans la PR.
- `gofmt`, `go vet`, `staticcheck` ; tests `go test ./... -race`.
- Configuration par variables d'environnement uniquement ; échec au démarrage si une variable manque.

## 9. Tests (rappel, détaillé dans le doc 16)

- Tests à côté du code (`*.test.ts`). Vitest avec `@cloudflare/vitest-plugin` (successeur de `vitest-pool-workers`, déprécié) pour l'API, Vitest pour `shared` et `web`, Playwright pour l'E2E.
- Tests d'API sur une **vraie base PostgreSQL** (Docker), jamais sur des mocks de SQL.
- Fournisseurs externes : implémentations factices (`providers/*/fake.ts`) et `tools/fake-saspay`.

## 10. Git

- Branche de travail fournie par la session ; jamais de push sur `main` sans accord explicite.
- Un commit = une intention. Message en français, à l'impératif, comme l'historique existant : `Ajoute la vérification OTP`, `Corrige le double crédit sur webhook rejoué`.
- Ne jamais committer : `.env`, `.dev.vars`, secrets, dumps de base, `node_modules`, builds.
