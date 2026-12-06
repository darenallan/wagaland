# VinBet — mémoire projet pour Claude Code

Plateforme de jeux en ligne (PWA) pour 7 pays d'Afrique de l'Ouest, avec paiements mobile money via SasPay. Démarrage léger (~5 000 utilisateurs), mais **argent réel** : la justesse prime sur la vitesse.

> Tout le travail se fait dans `vinbet/` (cf. `CLAUDE.md` racine). Seule exception (validée) : les workflows `.github/workflows/vinbet-*.yml` à la racine (doc 14 § 6).

## État du projet

- **Lot en cours : L0** (squelette). Mettre à jour cette ligne à chaque fin de lot.
- Pas encore de code applicatif. Existant : `docs/brand/`, `brand/logo/`, `themes/` (tokens CSS `--vb-*`, thèmes encre et indigo), `packages/shared/src/countries.ts`.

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

Seuls les docs **01, 02, 03, 14 et 17** existent. Les autres (04 schéma, 05 API, 06 auth, 07 grand livre, 08 paiements, 09 socle jeux, 10 fiches jeux, 11 front, 12 back-office, 13 sécurité, 15 extensions conformité, 16 tests) sont rédigés **juste avant le lot qui en a besoin** (tableau du doc 17).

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

À créer en L0 (doc 14 § 2), puis **remplacer ce bloc par les commandes réelles** :

```bash
npm run dev          # web (5173) + api (8787) [+ fake-saspay (8788) dès L4]
npm run test         # unitaires + intégration (PostgreSQL Docker)
npm run test:e2e     # Playwright
npm run lint && npm run typecheck
npm run db:migrate   # dbmate up      | db:new <nom> | db:rollback | db:seed | db:reset
cd apps/payout-relay && go test -race ./...
```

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
