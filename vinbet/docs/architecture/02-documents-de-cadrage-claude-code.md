# VinBet — Documents de cadrage pour Claude Code

> **Objectif :** donner à Claude Code tout ce qu'il lui faut pour **coder la plateforme de bout en bout sans inventer** : règles métier, contrats, données de référence, critères d'acceptation.
> **Hors périmètre :** le juridique et la conformité (licences, CGU, KYC réglementaire). Une autre équipe s'en occupe en parallèle et transmettra ses exigences, qui seront intégrées ensuite. Le code prévoit seulement des **points d'extension** pour les accueillir sans refonte (doc n° 15).
> **Référence :** [`01-architecture-systeme.md`](01-architecture-systeme.md) (architecture validée).

---

## 1. Décisions confirmées depuis l'architecture

### 1.1 Pays acceptés à l'inscription : liste fermée de 7 pays

| Pays | ISO2 | Indicatif | Devise | Réseaux SasPay (dépôt / retrait) |
|---|---|---|---|---|
| Burkina Faso | `BF` | +226 | XOF | `orange_bf` (OTP USSD avant paiement), `moov_bf` |
| Côte d'Ivoire | `CI` | +225 | XOF | `orange_ci` (OTP USSD avant paiement), `mtn_ci`, `moov_ci`, `wave_ci` |
| Bénin | `BJ` | +229 | XOF | `mtn_bj`, `moov_bj`, `celtiis_bj` |
| Togo | `TG` | +228 | XOF | `togocel`, `moov_tg` |
| Sénégal | `SN` | +221 | XOF | `orange_sn`, `wave_sn`, `freemoney_sn`, `wizall_sn` (OTP après le push) |
| Mali | `ML` | +223 | XOF | `orange_ml`, `moov_ml`, `mobi_cash_ml` |
| Niger | `NE` | +227 | XOF | `airtel_ne` **uniquement** |

Règles :

- L'écran d'inscription propose **un sélecteur de pays limité à ces 7 entrées** (drapeau, nom, indicatif), puis le numéro national.
- Le serveur **rejette tout autre indicatif**, même si quelqu'un appelle l'API directement. La liste vit dans **un seul fichier de référence** partagé par le front et l'API (doc n° 3).
- Le pays enregistré sur le profil est celui de l'indicatif. Il pilote la pré-sélection du pays au dépôt et au retrait.

> ⚠️ **Point à trancher (Niger) :** SasPay ne couvre au Niger que **Airtel**. Un utilisateur nigérien chez un autre opérateur pourra s'inscrire, mais ne pourra ni déposer ni retirer avec son numéro. Trois options : (a) n'accepter que les numéros Airtel au Niger, (b) laisser l'inscription ouverte et afficher « dépôt indisponible pour votre opérateur », (c) autoriser au Niger un numéro de paiement différent du numéro de compte. Recommandation : **(b) pour le MVP**, simple et honnête.

### 1.2 Supabase en plan payant : **aucun programme de « réveil » à écrire**

La mise en pause automatique ne concerne que le **plan gratuit** (projet inactif pendant 7 jours). **Un projet en plan payant (Pro) n'est jamais mis en pause** : un script qui appelle la base 2 à 3 fois par jour serait inutile. Je n'ai pas pu revérifier la page tarifaire Supabase depuis cette session (accès réseau limité à la doc SasPay). C'est donc à confirmer sur la page tarifaire au moment de souscrire.

Ce qui est utile, en revanche, et déjà prévu :

- Le **cron de réconciliation** des paiements interroge la base **toutes les 5 minutes** : elle n'est jamais inactive.
- Un **contrôle de santé** (`GET /api/health` qui exécute un `SELECT 1` via Hyperdrive), appelé par un cron et par un moniteur externe, **alerte** si la base ne répond plus. C'est de la surveillance, pas du maintien en éveil. Ce contrôle figure dans le doc n° 14.

### 1.3 Jeux développés en interne

Pas de moteur externe ni de fournisseur de jeux. Les 5 jeux reposent sur un **socle commun maison** (RNG vérifiable, cycle de mise, règlement par le grand livre) et sur **une fiche par jeu** (docs n° 9 et 10).

---

## 2. Principes de rédaction (pour que Claude Code soit efficace)

1. **Un document = un sujet**, en Markdown, dans `vinbet/docs/specs/`. Viser 2 à 6 pages, pas un roman.
2. **Décider, pas discuter.** Les alternatives sont dans l'architecture. Ici on écrit la règle retenue, avec ses valeurs chiffrées (TTL, quotas, plafonds).
3. **Critères d'acceptation testables** pour chaque fonctionnalité, au format *Étant donné / Quand / Alors*. Claude Code les transforme directement en tests.
4. **Exemples concrets** : requêtes et réponses JSON, lignes SQL, numéros de test.
5. **Section « Interdits »** dans chaque doc sensible. Exemples : ne jamais créditer sans `/verify/`, ne jamais mettre `/api/*` en cache, ne jamais calculer un résultat de jeu côté client.
6. **Données de référence en fichiers machine** (`.json`/`.ts`) plutôt qu'en prose quand c'est possible : pays, réseaux, jeux, codes d'erreur.
7. **Copie locale de la doc des fournisseurs** : Claude Code n'a pas forcément accès au réseau, et SasPay demande explicitement de n'inventer aucun endpoint.

---

## 3. Liste des documents, dans l'ordre de rédaction

| # | Document (fichier) | Objectif | Ce qu'il doit trancher / contenir |
|---|---|---|---|
| 0 | **`vinbet/CLAUDE.md`** — mémoire du projet | Ce que Claude Code lit **à chaque session** | Stack et versions ; arborescence du dépôt ; commandes (`dev`, `test`, `lint`, `migrate`, `deploy:staging`) ; conventions ; **règles non négociables** (argent, sécurité, cache) ; définition de « terminé » (tests verts, lint, migration fournie, doc à jour) ; index des specs avec « lire X avant de toucher à Y » |
| 1 | **`specs/01-decisions-figees.md`** — registre de décisions (ADR courts) | Éviter que Claude Code ne remette en cause les choix | Une ligne par décision avec son pourquoi : TS/Workers/Hono, Svelte, Postgres Supabase via Hyperdrive, relais Go pour les payouts, softpay principal + checkout en secours, 7 pays XOF, montants en entiers, sessions en cookie serveur, jeux maison |
| 2 | **`specs/02-structure-et-conventions.md`** | Un code homogène d'une session à l'autre | Monorepo (`apps/web`, `apps/api`, `apps/payout-relay`, `packages/shared`, `db/migrations`) ; nommage ; format d'erreur API unique (`{error:{code,message}}`) ; journalisation (JSON, masquage des numéros) ; gestion des dates (UTC, ISO 8601) ; style des commits ; règles d'ajout de dépendances |
| 3 | **`specs/03-referentiel-pays-reseaux.md`** + **`packages/shared/countries.ts`** | Source unique des 7 pays | ISO2, indicatif, drapeau, devise, longueur et format du numéro national, exemples valides et invalides par pays, réseaux SasPay actifs par pays, réseaux à OTP (avant ou après paiement) et leurs consignes USSD, ordre d'affichage, pays par défaut du sélecteur (géolocalisation Cloudflare si elle tombe dans la liste, sinon le premier) |
| 4 | **`specs/04-schema-base-de-donnees.md`** + **`db/migrations/0001_init.sql`** | Le modèle de données, sans ambiguïté | DDL complet : `users`, `otp_challenges`, `sessions`, `games`, `ledger_*`, `deposits`, `withdrawals`, `bets`, `game_rounds`, `webhook_events`, `audit_log` ; contraintes, index, enums ; rôles PostgreSQL et droits (`REVOKE` sur le grand livre) ; seed des 5 jeux ; conventions de migration (versionnées, jamais modifiées après merge) |
| 5 | **`specs/05-contrat-api.md`** (idéalement **`openapi.yaml`**) | Le contrat entre le front, l'API et les tests | Chaque endpoint : méthode, chemin, authentification, schéma de requête et de réponse, codes d'erreur métier, `Idempotency-Key` obligatoire ou non, quotas ; pagination ; en-têtes de cache par route |
| 6 | **`specs/06-auth-otp-sessions.md`** | Inscription et connexion rapides et sûres | Écrans et états ; valeurs chiffrées (code à 6 chiffres, TTL 5 min, 5 essais, renvoi après 60 s, quotas par numéro, IP et préfixe) ; Turnstile ; interface `SmsProvider` + **implémentation factice en dev** (code affiché dans les logs locaux uniquement) ; cookie `__Host-` ; durées de session ; step-up OTP (retrait) ; parcours « compte existant = connexion » ; critères d'acceptation |
| 7 | **`specs/07-grand-livre.md`** | Des soldes qui ne mentent jamais | Plan de comptes ; **écritures exactes pour chaque opération** (dépôt, blocage, règlement et libération de retrait, mise, gain, annulation de manche) ; invariants (Σ = 0, solde ≥ 0) ; ordre de verrouillage ; idempotence ; **tests de propriétés** exigés ; fonction unique `postEntry()`, seule autorisée à écrire |
| 8 | **`specs/08-paiements-saspay.md`** + **`docs/vendor/saspay/`** (OpenAPI, AGENTS.md, pages webhooks, payouts et formats, copiées localement) | Dépôts et retraits fiables | Correspondance de nos états avec ceux de SasPay ; machines d'état dépôt et retrait avec **toutes** les transitions ; requêtes SasPay exactes par cas (push, `checkout_url`, OTP avant ou après paiement) ; webhooks (signature, dédoublonnage, file) ; cron de réconciliation ; règles d'auto-approbation des retraits (seuils en paramètres) ; protocole Worker ↔ relais Go (ordre signé) ; **faux serveur SasPay** pour les tests ; scénarios avec les numéros sandbox (`…0` succès, `…1` échec, `…2` solde insuffisant, `…9` attente) |
| 9 | **`specs/09-socle-jeux.md`** | Le moteur commun aux 5 jeux maison | Interface `GameEngine` (`validateBet`, `play`/`resolve`, `settle`) ; **RNG vérifiable** (graine serveur engagée par son hash, graine client, nonce, dérivation HMAC-SHA256 vers un nombre en [0,1) — algorithme écrit noir sur blanc) ; cycle de vie d'une mise ; plafonds de mise et de gain ; avantage maison en **configuration** (`games.config`) ; règlement par le grand livre ; page « Vérifier une partie » ; **tests statistiques** (simulation de 1 M parties, RTP dans la tolérance) |
| 10 | **`specs/10-jeux/<slug>.md`** — une fiche par jeu (Envol/Crash d'abord, puis Dés Duel, La Roue, Pile ou Face, Chasse au trésor) | Les règles exactes de chaque jeu | Règles en français simple ; **formule mathématique** du résultat et du gain ; table des paiements ; RTP visé ; paramètres configurables ; états de l'interface ; cas limites (déconnexion, double clic, mise à la dernière milliseconde). **Pour le Crash en plus** : phases et durées, protocole WebSocket (messages et schémas), Durable Object par salle, encaissement auto/manuel, reprise après coupure |
| 11 | **`specs/11-front-pwa.md`** | Une interface cohérente et une PWA sans risque | Routes et écrans ; composants (à partir de `docs/brand/02` et des tokens `themes/*.css`) ; thèmes encre/indigo et A/B côté serveur ; surface claire caisse ; manifeste ; **règles du Service Worker par route** ; budget de performance ; accessibilité (contraste, clavier, cibles tactiles) ; textes d'interface en FR (fichier de chaînes, pas de texte en dur) ; états de chargement, vides et erreurs |
| 12 | **`specs/12-back-office.md`** | Opérer la plateforme | Rôles (support, finance, admin) et matrice de droits ; écrans (recherche utilisateur, détail compte et grand livre, file de retraits à valider, catalogue de jeux, paramètres de limites, journal d'audit) ; double validation au-delà d'un seuil ; aucune modification directe de solde (écriture d'ajustement seulement) |
| 13 | **`specs/13-securite.md`** | Exigences vérifiables, pas des intentions | Liste ASVS retenue sous forme de cases à cocher ; en-têtes HTTP et CSP exacts ; CSRF ; validation des entrées ; quotas par route ; gestion des secrets (noms, emplacement, rotation) ; masquage dans les logs ; durcissement du VPS du relais (pare-feu, systemd, Tunnel) ; tests de sécurité automatisés attendus |
| 14 | **`specs/14-environnements-et-deploiement.md`** | Faire tourner, tester et livrer | Installation locale (Postgres en Docker, `wrangler dev`, faux SMS et faux SasPay) ; variables d'environnement et secrets par environnement (local, staging en sandbox SasPay, prod) ; CI GitHub Actions (lint, tests, migrations) ; déploiement Worker et relais ; crons (réconciliation 5 min, expiration, contrôle de santé, rapprochement quotidien) ; surveillance et alertes |
| 15 | **`specs/15-points-extension-conformite.md`** | Intégrer plus tard le juridique sans refonte | Pages de contenu éditables (CGU, confidentialité, aide) depuis la base ou le Markdown ; **acceptation versionnée** des CGU ; champ `kyc_level` et blocages paramétrables (« retrait au-delà de X nécessite le niveau Y ») ; moteur de limites joueur (dépôt, perte, session, auto-exclusion) activable par configuration ; drapeaux de fonctionnalités par pays. **Aucun contenu juridique** : seulement les emplacements |
| 16 | **`specs/16-strategie-de-tests.md`** | Prouver que ça marche, surtout l'argent | Pyramide et outils (Vitest + pool Workers, Playwright, `go test`) ; base de test isolée par suite ; fixtures ; couverture minimale **100 % des transitions** des machines d'état et du grand livre ; tests de concurrence (double clic, webhooks rejoués, mises simultanées) ; parcours E2E clés |
| 17 | **`specs/17-plan-de-livraison.md`** | Faire avancer Claude Code lot par lot | Lots ordonnés, chacun avec périmètre, docs à lire, critères de sortie : **L0** squelette + CI + santé → **L1** auth OTP → **L2** catalogue + fiches jeux affichées → **L3** grand livre + portefeuille → **L4** dépôts → **L5** retraits + relais Go → **L6** socle jeux + Envol (Crash) → **L7** les 4 autres jeux → **L8** back-office → **L9** PWA, performance et durcissement |

---

## 4. Ordre de production recommandé

> **État au 6/12/2026 :** rédigés : **0** (`vinbet/CLAUDE.md`), **1**, **2**, **3** (+ `packages/shared/src/countries.ts`), **14**, **17** (dans `vinbet/docs/specs/`). Les autres se rédigent juste avant leur lot.

1. **Avant la première ligne de code :** 0, 1, 2, 3, 14, 17. Avec ces six-là, Claude Code peut monter le squelette (lot L0).
2. **Avant chaque lot**, rédiger ou finaliser **seulement** les docs que ce lot consomme :

| Lot | Docs nécessaires |
|---|---|
| L1 Auth | 4 (tables auth), 5 (routes auth), 6, 13 |
| L2 Catalogue | 4 (`games`), 5, 10 (fiches courtes), 11 |
| L3 Grand livre | 4, 7, 16 |
| L4 et L5 Paiements | 5, 8, vendor SasPay, 13 |
| L6 et L7 Jeux | 9, 10 |
| L8 Back-office | 12, 15 |
| L9 Finition | 11, 13, 16 |

3. **Après chaque lot :** mettre à jour `CLAUDE.md` et le doc concerné avec ce qui a été réellement fait. La doc suit le code, pas l'inverse.
