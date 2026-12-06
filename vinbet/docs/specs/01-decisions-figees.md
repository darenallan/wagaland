# 01 — Décisions figées

> **Statut :** validé · **Pour :** Claude Code et toute personne qui code sur VinBet
> **Règle :** ces décisions **ne se rediscutent pas pendant un lot**. Si l'une d'elles bloque, écrire le problème et une proposition dans la section « Remises en question » en bas de ce fichier, puis **demander une validation** avant de coder autrement.
> **Contexte détaillé :** [`docs/architecture/01-architecture-systeme.md`](../architecture/01-architecture-systeme.md)

Format : **décision**, puis *pourquoi*, puis ce que ça implique concrètement.

## Produit et périmètre

**DF-01 — Nom de la marque : VinBet.** *Pourquoi : décision de branding (commit `dd3730e`).* → Nom affiché, manifeste PWA et titres. Identifiant technique : `vinbet`.

**DF-02 — Inscription par téléphone + OTP uniquement (« Création rapide »).** *Pourquoi : public mobile, pas d'email.* → Le numéro E.164 est l'identifiant. Même parcours pour l'inscription et la connexion. Après l'OTP, on demande seulement le prénom et le nom. L'email et le mot de passe sont hors périmètre ; le modèle garde la porte ouverte (`auth_identities`).

**DF-03 — Liste fermée de 7 pays : BF, CI, BJ, TG, SN, ML, NE.** *Pourquoi : décision produit, alignée sur la couverture SasPay et la zone XOF.* → Source unique : `packages/shared/src/countries.ts`. Le pays du profil = pays de l'indicatif, immuable côté utilisateur. Voir doc 03.

**DF-04 — Le juridique est hors du périmètre technique.** *Pourquoi : une autre équipe s'en charge en parallèle.* → On ne rédige **aucun** contenu juridique (CGU, mentions, règles KYC). On prévoit seulement des **points d'extension** : pages de contenu éditables, CGU versionnées, `kyc_level`, limites joueur, drapeaux de fonctionnalités par pays (doc 15, lot L8).

**DF-05 — Cinq jeux maison, sans moteur ni fournisseur externe.** *Pourquoi : maîtrise totale des règles et du code.* → Socle commun (RNG vérifiable, cycle de mise, règlement via le grand livre) + une fiche par jeu. Les placeholders : Envol (crash), Dés Duel (dice), La Roue (wheel), Pile ou Face (coinflip), Chasse au trésor (mines). **Le résultat d'une partie est toujours calculé côté serveur.**

**DF-06 — Une seule devise : XOF, en entiers.** *Pourquoi : les 7 pays sont en franc CFA BCEAO, sans décimales.* → Montants stockés et transportés en **entiers** (`bigint` en base, `number` entier en TS, borné). Conversion en chaîne `"5000.00"` **uniquement** dans l'adaptateur SasPay. Aucun flottant pour l'argent, nulle part.

**DF-07 — Niger : inscription ouverte, caisse limitée à Airtel Money.** *Pourquoi : SasPay ne couvre qu'Airtel au Niger ; c'est l'option la plus simple et la plus honnête.* → Message explicite dans la caisse, aucun blocage par préfixe. *Validée par le porteur du projet le 6/12/2026.*

## Architecture et stack

**DF-10 — Un seul Worker Cloudflare sert la PWA (assets statiques) et l'API (`/api/*`).** *Pourquoi : un déploiement, aucun serveur à gérer.* → Monolithe modulaire (`auth`, `catalog`, `wallet`, `payments`, `games`, `admin`). Pas de microservices.

**DF-11 — TypeScript partout, sauf le relais de payout.** *Pourquoi : langage natif de Workers, schémas partagés front/API.* → `strict: true`. Pas de JavaScript non typé, pas d'autre langage côté Worker.

**DF-12 — Front : Svelte 5 + SvelteKit en mode SPA statique** (`adapter-static`, page de repli `index.html`). *Pourquoi : bundles légers sur réseau mobile, réutilisation des tokens CSS `--vb-*`.* → Pas de SSR. Le Worker sert le build via Workers Static Assets.

**DF-13 — API : Hono sur Workers ; validation avec Valibot**, schémas dans `packages/shared`. *Pourquoi : léger, typé, les mêmes schémas côté front et API.* → Toute entrée (corps, paramètres, en-têtes utiles) passe par un schéma. Pas de Zod en parallèle.

**DF-14 — Base : PostgreSQL managé chez Supabase, en plan payant, uniquement via Hyperdrive.** *Pourquoi : un grand livre d'argent réel exige de vraies transactions.* → Driver `postgres` (postgres.js), **SQL explicite sans ORM**. Data API/PostgREST désactivée, pas de clé `anon` côté client, Supabase Auth non utilisé. **Aucun programme de « réveil »** : un plan payant ne se met pas en pause. Un contrôle de santé sert à l'alerte (doc 14).

**DF-15 — Migrations : fichiers SQL versionnés, outil `dbmate`.** *Pourquoi : SQL pur, montée et descente, aucun couplage à un ORM.* → `db/migrations/AAAAMMJJHHMMSS_nom.sql`. Une migration mergée ne se modifie **jamais** : on en écrit une nouvelle.

**DF-16 — Asynchrone : Cloudflare Queues + Cron Triggers.** *Pourquoi : rejeux et file d'erreurs gérés par la plateforme.* → Chaque consommateur est **idempotent**.

**DF-17 — Jeux temps réel (Crash) : un Durable Object par salle**, en WebSocket *Hibernation*. *Pourquoi : une autorité unique, en un seul fil d'exécution, par manche.* → Les soldes restent dans PostgreSQL ; le Durable Object passe par le grand livre.

**DF-18 — Retraits : relais Go sur un VPS à IP fixe**, joint par Cloudflare Tunnel, **aucun port entrant**. *Pourquoi : SasPay exige une IP whitelistée pour `POST /payouts/initialize/`.* → Seul composant en Go. Il détient **seul** la clé SasPay `PAYOUT`, et le Worker n'a que la clé `PAYIN`.

**DF-19 — Monorepo npm workspaces.** *Pourquoi : aucun outil supplémentaire à installer.* → Arborescence dans le doc 02.

## Paiements

**DF-20 — Dépôt : softpay avec notre propre écran (pays et devise imposés par le profil) ; checkout hébergé en secours** avec `country` ISO2. *Pourquoi : la pré-sélection du pays est garantie.* → La PWA gère toujours les deux issues : push USSD ou redirection vers `checkout_url`.

**DF-21 — Webhook = signal, `/verify/` = vérité.** *Pourquoi : les webhooks peuvent être dupliqués, perdus ou forgés.* → Aucun crédit ni débit définitif sans `GET /payments/{id}/verify/` ou `GET /payouts/{id}/verify/` à `SUCCESS`. Cron de réconciliation toutes les 5 min.

**DF-22 — `Idempotency-Key` = identifiant de notre intention** (`deposit.id`, `withdrawal.id`) sur softpay et payout. *Pourquoi : un retry réseau ne doit jamais débiter deux fois.* → Un payout `FAILED` = nouvelle demande de retrait, donc nouvelle clé.

**DF-23 — Retrait vers le seul numéro vérifié du compte (MVP).** *Pourquoi : limite la fraude et le vol de compte.* → Le bénéficiaire n'est pas saisissable. Step-up OTP avant chaque retrait.

## Données, argent et sécurité

**DF-30 — Grand livre en partie double, append-only.** *Pourquoi : des soldes auditables et justes.* → Une seule fonction `postEntry()` écrit dans le grand livre. `balance >= 0` imposé par contrainte. Aucun `UPDATE` ou `DELETE` sur les écritures. Une correction = une écriture d'ajustement.

**DF-31 — Sessions serveur, cookie `__Host-vb_sid`** (HttpOnly, Secure, SameSite=Lax). Seul le SHA-256 du jeton est stocké. *Pourquoi : révocation immédiate, rien de volable par JavaScript.* → Pas de JWT, et rien dans `localStorage`.

**DF-32 — Aucune donnée personnelle ni financière en cache côté client.** *Pourquoi : un solde périmé crée litiges et fraude.* → `/api/*` est en `NetworkOnly` dans le Service Worker et `Cache-Control: no-store` côté serveur, sauf le catalogue public `GET /api/games`.

**DF-33 — Identifiants UUID, dates en UTC.** → `uuid` générés par PostgreSQL (`gen_random_uuid()`), `timestamptz`, ISO 8601 dans l'API, affichage dans le fuseau de l'appareil.

**DF-35 — Workflows CI/CD à la racine : `.github/workflows/vinbet-*.yml`.** *Pourquoi : GitHub ne lit les workflows qu'à cet emplacement ; c'est la seule exception à la règle « tout dans `vinbet/` », inscrite dans le `CLAUDE.md` racine.* → Filtre `paths: ["vinbet/**"]`, `working-directory: vinbet`, préfixe `vinbet-` dans le nom des fichiers.

**DF-34 — Thèmes encre et indigo, A/B 50/50 attribué côté serveur** (cookie `vb_theme`) ; surface claire pour la caisse et le légal. *Pourquoi : choix de branding déjà faits (`docs/brand/07`, `09`).* → Tokens `themes/*.css` réutilisés tels quels. **Consentement requis par défaut** (validé par le porteur du projet le 6/12/2026) : sans cookie `vb_consent=granted`, thème « encre », aucun cookie `vb_theme`, visiteur hors expérience ; retrait du consentement = suppression de `vb_theme`. Le bandeau et ses textes arrivent avec les écrans L1 (contenu juridique hors périmètre, DF-04).

---

## Remises en question

*(vide)* — Format d'une entrée : date, décision visée, problème rencontré, proposition, statut (en attente, acceptée ou refusée).
