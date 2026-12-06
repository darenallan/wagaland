# VinBet — mémoire projet pour Claude Code

Plateforme de jeux en ligne (PWA) pour 7 pays d'Afrique de l'Ouest, avec paiements mobile money via SasPay. Démarrage léger (~5 000 utilisateurs), mais **argent réel** : la justesse prime sur la vitesse.

> Tout le travail se fait dans `vinbet/` (cf. `CLAUDE.md` racine). Seule exception (validée) : les workflows `.github/workflows/vinbet-*.yml` à la racine (doc 14 § 6).

## État du projet

- **Lot terminé : L0** (squelette, outillage, santé) **en local + CI** — le déploiement staging attend les infos du doc 14 § 10. **Lot en cours : L1** (inscription OTP) : docs 04, 05, 06 et 13 **rédigés, en attente de validation — ne pas coder avant** (puis implémenter, vérifier les critères de sortie, mettre à jour ce fichier). Mettre à jour cette ligne à chaque fin de lot.
- Existant : monorepo complet (`apps/api`, `apps/web`, `apps/payout-relay`, `packages/shared`, `tools/`, `db/`), `docs/brand/`, `brand/logo/`, `themes/` (tokens CSS `--vb-*`, thèmes encre et indigo). Pas encore de table métier : la seule migration est technique (`pgcrypto`).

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

Existent : **01, 02, 03, 14, 17, 18**, et — **en attente de validation du porteur du projet** — **04, 05, 06, 13** (rédigés pour L1 ; 04, 05 et 13 seront complétés lot par lot). Les autres (07 grand livre, 08 paiements, 09 socle jeux, 10 fiches jeux, 11 front, 12 back-office, 15 extensions conformité, 16 tests) sont rédigés **juste avant le lot qui en a besoin** (tableau du doc 17).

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
npm run dev                      # web (5173) + api (8787) [+ fake-saspay (8788) dès L4]
npm test                         # migre vinbet_test puis lance les tests de chaque workspace (vraie base)
npm run test:e2e                 # build du web + Playwright contre `wrangler dev` (PW_CHROMIUM_PATH = Chromium préinstallé)
npm run lint && npm run typecheck && npm run build
npm run db:migrate | db:rollback | db:new <nom> | db:seed | db:reset   # dbmate ; reset/seed refusés hors base locale
cd apps/payout-relay && go vet ./... && go test -race ./...             # + staticcheck (voir CI)
```

### Particularités de l'outillage (constatées en L0)

- **SvelteKit 3** : plus de `svelte.config.js`, la config (adapter, CSP) est dans `apps/web/vite.config.ts` ; `$lib` est remplacé par `#lib/…` (imports avec extension `.ts`) ; `tsconfig` étend `$app/tsconfig`.
- **Tests d'API** : `@cloudflare/vitest-plugin` (l'ancien `vitest-pool-workers` est déprécié), dans workerd, sur PostgreSQL réel (`TEST_DATABASE_URL`). Faux `ASSETS` : le build du web n'est pas requis.
- `apps/web/static/{themes,icons,favicon.ico}` et `src/lib/assets/` sont **générés** depuis `themes/` et `brand/logo/dist/` (`npm run sync:brand -w @vinbet/web`) et ignorés par Git : ne jamais les éditer.
- Le Worker passe en premier sur toutes les pages HTML (attribution du thème A/B, DF-34) : voir `run_worker_first` dans `wrangler.jsonc`.
- `tools/scripts/pg-local.sh` : PostgreSQL local sans Docker (sessions cloud), écoute `127.0.0.1` seulement.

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
