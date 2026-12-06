# VinBet — Architecture système (PWA, backend, paiements SasPay)

> **Statut :** proposition d'architecture v1, à valider avant la conception détaillée.
> **Date :** 6 décembre 2026.
> **Nom :** la demande parle de « Winbet ». Le dépôt et le dossier de marque utilisent **VinBet** (commit `dd3730e`). Ce document garde **VinBet**. Le renommage est trivial s'il faut revenir à Winbet.
> **Sources SasPay :** lues le 6/12/2026 sur `https://docs.saspay.me/llms.txt`, `/api-reference/openapi.json` et les pages *Introduction*, *Paiements*, *Checkout*, *Softpay*, *Retraits*, *Webhooks*, *Formats*, *Sandbox*, *AGENTS.md*. Ce qui n'y figure pas est marqué **hypothèse**.

---

## 0. Synthèse des décisions

| # | Décision | En une phrase |
|---|---|---|
| D1 | **Une seule application TypeScript sur Cloudflare Workers** (PWA statique + API `/api/*`) | Un langage, un déploiement, aucun serveur à gérer pour 95 % du système. |
| D2 | **Base de données : PostgreSQL (Supabase), accessible seulement depuis le Worker via Hyperdrive** | L'argent réel exige de vraies transactions interactives ; D1 conviendrait au volume, mais pas aux garanties attendues. |
| D3 | **Dépôts en *softpay* avec notre propre écran**, et le **checkout hébergé (`country` ISO2) en secours** | Le pays est **imposé** par nous (champ `country` requis) : l'utilisateur ne voit jamais la liste des pays. |
| D4 | **Retraits via un petit relais Go à IP fixe** (VPS, derrière Cloudflare Tunnel, aucun port entrant) | SasPay exige une **IP whitelistée** pour `POST /payouts/initialize/` ; un Worker n'a pas d'IP de sortie fixe. |
| D5 | **Grand livre en partie double**, montants en **entiers** (unités mineures), soldes jamais calculés côté client | L'intégrité des soldes est l'actif n° 1. |
| D6 | **Webhook = signal, `/verify/` = vérité** | Aucun crédit sans revérification auprès de SasPay, et des tâches cron rattrapent les webhooks perdus. |
| D7 | **OTP maison** (SMS via un fournisseur derrière une interface) et **sessions serveur** en cookie `__Host-` | Pas de JWT dans `localStorage`, révocation immédiate. |
| D8 | **Lancement limité à la zone XOF (UEMOA)** : BF, BJ, CI, ML, NE, SN, TG | Une seule devise, aucun change, des retraits sans `currency_country_mismatch`. |
| D9 | **Catalogue de jeux piloté par les données** (table `games` + `engine_type`) | Les 5 placeholders se remplacent sans toucher au code de navigation. |

---

## 1. Vue d'ensemble

### 1.1 Composants

```mermaid
flowchart LR
  subgraph Client["Téléphone de l'utilisateur"]
    PWA["PWA VinBet<br/>Svelte + Service Worker"]
  end

  subgraph CF["Cloudflare"]
    direction TB
    ASSETS["Workers Static Assets<br/>(shell PWA, JS/CSS hashés)"]
    API["Worker API (Hono, TS)<br/>/api/*"]
    Q["Queues<br/>webhooks · payouts"]
    CRON["Cron Triggers<br/>réconciliation"]
    DO["Durable Objects<br/>salles de jeu temps réel (Crash)"]
    TS["Turnstile<br/>anti-bot OTP"]
    ACC["Cloudflare Access<br/>back-office"]
    HD["Hyperdrive<br/>pool de connexions"]
  end

  subgraph DATA["Données"]
    PG[("PostgreSQL<br/>Supabase<br/>système de référence")]
  end

  subgraph RELAY["VPS IP fixe (UE)"]
    GO["payout-relay (Go)<br/>aucun port entrant"]
    CFD["cloudflared<br/>(Tunnel sortant)"]
  end

  SMS["Fournisseur SMS<br/>(OTP)"]
  SAS["SasPay API<br/>api.saspay.me/api/v1"]
  SASPAGE["Page hébergée SasPay<br/>pay.saspay.me / opérateur"]

  PWA -- HTTPS --> ASSETS
  PWA -- "HTTPS + cookie de session" --> API
  PWA -- WebSocket --> DO
  API --> HD --> PG
  DO --> HD
  API --> Q
  CRON --> API
  API -- "PAYIN : softpay, checkout, verify" --> SAS
  API -- "envoi OTP" --> SMS
  Q -- "Tunnel + jeton de service" --> CFD --> GO
  GO -- "PAYOUT : initialize (IP whitelistée)" --> SAS
  SAS -- "webhooks signés HMAC" --> API
  PWA -. redirection si checkout_url .-> SASPAGE
```

### 1.2 Séparation des responsabilités

| Composant | Responsabilité | Ne fait **jamais** |
|---|---|---|
| PWA (navigateur) | Afficher l'interface, collecter les saisies, sonder l'état **de notre API** | Calculer un solde, appeler SasPay, garder un secret, mettre en cache une donnée de compte |
| Worker API | Authentification, règles métier, grand livre, appels PAYIN à SasPay, réception des webhooks | Initier un payout (la clé PAYOUT n'y est pas) |
| Queues + Cron | Traitement asynchrone et idempotent des webhooks, réconciliation, expiration des intentions | Créditer un compte sans `/verify/` |
| Durable Objects | Autorité temps réel d'une manche de jeu (phases, multiplicateur, encaissements) | Tenir des soldes : ils écrivent dans le grand livre PostgreSQL |
| payout-relay (Go) | Seul détenteur de la clé SasPay **PAYOUT**. Exécute `POST /payouts/initialize/` depuis une IP fixe | Décider d'un retrait : il exécute un ordre déjà validé et signé |
| PostgreSQL | Source de vérité : utilisateurs, sessions, grand livre, intentions de paiement, événements | Être exposé à Internet (Data API Supabase désactivée, pas de clé `anon` côté client) |

### 1.3 Pourquoi pas de microservices

À ~5 000 utilisateurs, la complexité est dans **la justesse des flux d'argent**, pas dans la charge. Un *monolithe modulaire* (modules `auth`, `catalog`, `wallet`, `payments`, `games`, `admin` dans un seul Worker) est plus facile à sécuriser, tester et auditer. Le seul composant séparé (le relais de payout) l'est pour une **contrainte réseau** imposée par SasPay, pas par goût du découpage.

---

## 2. Architecture PWA

### 2.1 Installation

- `manifest.webmanifest` : `name: "VinBet"`, `display: "standalone"`, `start_url: "/?source=pwa"`, `scope: "/"`, `background_color`/`theme_color` = `--vb-bg` du thème servi (encre `#0E1B2C` ou indigo `#17163A`). Les icônes partent de `brand/logo/dist/vinbet-avatar-*-{180,512}.png`. Ajouter une variante *maskable* 512 px avec marge de sécurité.
- Android et Chrome : bouton « Installer » discret, branché sur `beforeinstallprompt`, proposé **après** une première action réussie (inscription), jamais au premier écran.
- iOS : pas de `beforeinstallprompt`. Encart d'aide « Partager → Sur l'écran d'accueil », affiché une seule fois.

### 2.2 Stratégie de cache (règle d'or : **rien de personnel en cache**)

| Ressource | Stratégie Service Worker | Justification |
|---|---|---|
| Shell HTML, JS/CSS hashés, polices, icônes | *Precache* (versionné au build) | Démarrage instantané, même sur un réseau 3G médiocre |
| Vignettes de jeux | *Stale-while-revalidate*, max 50 entrées, 30 jours | Images publiques et lourdes |
| `GET /api/games` (catalogue public) | *Network-first*, repli sur le cache si hors ligne, avec un bandeau « hors ligne » | Contenu public et peu volatil |
| **Tout le reste de `/api/*`** (solde, profil, transactions, dépôts, retraits, session) | **`NetworkOnly`**, plus `Cache-Control: no-store` côté serveur | Un solde périmé crée litiges et fraude |
| Navigation hors ligne | Page `/offline` pré-cachée : « Connexion requise pour jouer ou payer » | Aucun jeu ni paiement hors ligne |

Garde-fous :
- Le Service Worker **refuse de mettre en cache** toute réponse portant `Set-Cookie` ou `Cache-Control: private/no-store`.
- Au logout : `caches.delete()` des caches *runtime*, purge d'IndexedDB (qui ne doit de toute façon rien contenir de sensible).
- Mise à jour : nouveau SW en attente, puis toast « Nouvelle version », puis `skipWaiting` **sur action de l'utilisateur**, jamais pendant une partie ou un paiement.
- Budget de performance : **≤ 150 Ko de JS gzip** au premier chargement, LCP < 2,5 s sur un Android d'entrée de gamme en « Fast 3G ».

### 2.3 Thèmes

Le test A/B encre/indigo (`docs/brand/07`) est attribué **côté serveur** par le Worker (cookie `vb_theme`, réponse `Vary: Cookie` pour le HTML). La surface claire « caisse » (`docs/brand/09`) habille les écrans Dépôt et Retrait.

---

## 3. Parcours détaillés

### 3.1 Inscription rapide (et connexion) par OTP

Un **seul parcours** sert à l'inscription et à la connexion : le numéro **est** l'identifiant.

```mermaid
sequenceDiagram
  autonumber
  actor U as Utilisateur
  participant P as PWA
  participant W as Worker API
  participant DB as PostgreSQL
  participant S as Fournisseur SMS

  U->>P: Choisit son pays (pré-rempli via request.cf.country) et saisit son numéro
  P->>P: Validation libphonenumber-js (mobile, pays autorisé)
  P->>W: POST /api/auth/otp/start {phone, country, turnstileToken}
  W->>W: Vérifie Turnstile, normalise en E.164, recalcule le pays à partir du numéro
  W->>W: Limites : par numéro, par IP, par préfixe, par jour
  W->>DB: INSERT otp_challenge (hash HMAC du code, expire à +5 min, tentatives 0)
  W->>S: Envoi SMS « Code VinBet : 482913 »
  W-->>P: 202 {challengeId, resendIn: 60}
  U->>P: Saisit le code
  P->>W: POST /api/auth/otp/verify {challengeId, code}
  W->>DB: Comparaison en temps constant, tentatives +1 (max 5), consommation unique
  alt Numéro inconnu
    W->>DB: INSERT user (phone_e164, country_iso2, currency, status=PENDING_PROFILE) + comptes du grand livre
  end
  W->>DB: INSERT session (hash du jeton)
  W-->>P: 200 + Set-Cookie __Host-vb_sid (HttpOnly, Secure, SameSite=Lax)
  alt status = PENDING_PROFILE
    P->>U: Écran « Prénom + Nom » (+ case « J'ai 18 ans ou plus » et CGU)
    P->>W: PATCH /api/me {firstName, lastName, isAdultDeclared, termsVersion}
    W->>DB: status=ACTIVE
  end
  P->>U: Accueil (catalogue)
```

Règles clés :

- **Pays de référence = pays déduit du numéro E.164**, pas de l'IP ni du seul sélecteur. Le sélecteur sert d'aide à la saisie ; si l'utilisateur choisit « Burkina Faso » et tape un `+225…`, le serveur retient `CI` et l'interface l'affiche. `users.country_iso2` est **immuable** côté utilisateur (modification réservée au support, avec trace d'audit).
- Liste blanche de pays au lancement : **BF, BJ, CI, ML, NE, SN, TG** (cf. D8). Les autres pays reçoivent « Bientôt disponible » **avant** tout envoi de SMS, ce qui évite de payer des SMS inutiles.
- OTP : 6 chiffres via `crypto.getRandomValues`, stocké en `HMAC-SHA256(pepper, challengeId‖code)`. TTL de 5 min, 5 essais, renvoi après 60 s, au plus **3 envois par numéro et par heure** et **10 par IP et par heure**, plus un plafond journalier par préfixe pays (protection contre le *SMS pumping*).
- Session : jeton opaque de 256 bits, seul son SHA-256 est stocké. Expiration après 7 jours d'inactivité, durée absolue de 30 jours. Révocable depuis le back-office.
- **Step-up OTP** obligatoire pour : retrait, changement d'appareil + retrait, modification de limites de jeu responsable à la hausse.
- La « Création classique » (email + mot de passe) reste **hors périmètre**, mais le modèle `auth_identities(user_id, type, identifier)` permet de l'ajouter sans migration destructive.

### 3.2 Catalogue des 5 jeux modulaires

Modèle (PostgreSQL) :

```sql
CREATE TYPE game_status AS ENUM ('active', 'inactive', 'coming_soon');

CREATE TABLE games (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug         text NOT NULL UNIQUE CHECK (slug ~ '^[a-z0-9-]{2,40}$'),
  name         text NOT NULL,
  category     text NOT NULL,                 -- 'crash', 'dice', 'wheel', ...
  engine_type  text NOT NULL,                 -- clé du module front et du moteur serveur
  status       game_status NOT NULL DEFAULT 'coming_soon',
  sort_order   int  NOT NULL DEFAULT 100,
  thumbnail_url text,
  config       jsonb NOT NULL DEFAULT '{}'::jsonb, -- mises min/max, RTP cible, paramètres UI
  updated_at   timestamptz NOT NULL DEFAULT now()
);
```

Les 5 placeholders proposés (noms indicatifs, genres génériques) :

| sort | slug | Nom affiché | Catégorie / `engine_type` | Statut initial |
|---|---|---|---|---|
| 1 | `envol` | Envol | `crash` | `coming_soon` (premier moteur à développer) |
| 2 | `des-duel` | Dés Duel | `dice` | `coming_soon` |
| 3 | `roue` | La Roue | `wheel` | `coming_soon` |
| 4 | `pile-face` | Pile ou Face | `coinflip` | `coming_soon` |
| 5 | `tresor` | Chasse au trésor | `mines` | `coming_soon` |

Principes :
- Le front **ne connaît aucun jeu en dur**. Il appelle `GET /api/games` (public, `Cache-Control: public, max-age=60`, ETag) et affiche des cartes génériques. La route `/jeux/:slug` fait un `import()` dynamique du module `engines/<engine_type>`. Un moteur absent ou un statut `coming_soon` affiche l'écran « Bientôt disponible ».
- Remplacer un jeu = mettre à jour une ligne (nom, vignette, `engine_type`, `config`) depuis le back-office. Aucun redéploiement si le moteur existe déjà.
- **Les résultats de jeu sont calculés exclusivement côté serveur.** Interface de moteur commune : `placeBet()`, `resolve()`, `settle()`. RNG *provably fair* : graine serveur engagée par hash publié **avant** la manche et révélée après. Le *Crash* tourne dans un **Durable Object par salle**, qui fait autorité sur le temps et les phases ; les mises et gains passent par le grand livre (§ 3.5).

### 3.3 Dépôt via SasPay, pays pré-sélectionné

**Ce que dit la doc (faits) :**
- `POST /payments/softpay/` **exige** `country` (ISO2), `currency`, `network`, `customer{email, first_name, last_name, phone}` et `amount` (chaîne décimale). Le pays est donc **fixé par le marchand**. La réponse contient soit un **push USSD** (`checkout_url` vide), soit une **`checkout_url` vers laquelle il faut rediriger** (c'est « le fonctionnement normal de Wave, Orange Money, Djamo et des cartes »).
- `POST /checkout-sessions/` accepte `country` (ISO2, optionnel) : « *présélectionne le pays sur la page de paiement* ». Il accepte aussi `customer_phone` et `return_url`, mais **pas** `Idempotency-Key`.
- Orange Money **BF et CI** exigent un **OTP pré-paiement** (code USSD composé par le client) dans le champ `otp`. La liste se lit via `GET /pricing/my-rates/` (`otp_required`, `otp_instructions`). Wizall SN et Coris BJ exigent une confirmation **post-push** (`/confirm-otp/`).

**Conception retenue :** l'écran Dépôt de VinBet **est** le sélecteur. Pays et devise sont figés sur le profil, l'utilisateur choisit seulement l'opérateur de son pays et le montant, et le numéro est pré-rempli.

```mermaid
sequenceDiagram
  autonumber
  actor U as Utilisateur (BF)
  participant P as PWA
  participant W as Worker API
  participant DB as PostgreSQL
  participant SP as SasPay
  participant Q as Queue webhooks

  U->>P: Ouvre « Déposer »
  P->>W: GET /api/deposit/options
  W-->>P: {country:"BF", currency:"XOF", networks:[orange_bf(otp_required, instructions), moov_bf], min, max}
  U->>P: Choisit Moov, 5 000 XOF, numéro pré-rempli
  P->>W: POST /api/deposits {network, amount, phone} + Idempotency-Key (UUID client)
  W->>DB: INSERT deposit (CREATED, montant en entier, pays/devise du profil)
  W->>SP: POST /payments/softpay/ Idempotency-Key = deposit.id, country=BF, currency=XOF, metadata{deposit_id}
  SP-->>W: 201 {id, status: PENDING, checkout_url}
  W->>DB: deposit.status = PENDING, saspay_payment_id = id
  alt checkout_url non vide
    W-->>P: {next: "redirect", url}
    P->>U: Redirection vers la page opérateur, puis retour sur /caisse/depot/{id}
  else push USSD
    W-->>P: {next: "confirm_on_phone", instructions}
    P->>U: « Validez sur votre téléphone », sondage de GET /api/deposits/{id} toutes les 4 s
  end
  SP->>W: Webhook transaction.success (HMAC)
  W->>W: Vérifie timestamp (≤ 300 s) et signature (corps brut, temps constant)
  W->>DB: INSERT webhook_event (dédoublonnage)
  W->>Q: enqueue {saspay_tx_id}
  W-->>SP: 200 (en moins de 15 s)
  Q->>SP: GET /payments/{id}/verify/
  Q->>DB: TRANSACTION : deposit PENDING→SUCCEEDED (UPDATE conditionnel) + écriture au grand livre
  P->>W: GET /api/deposits/{id}
  W-->>P: SUCCEEDED + nouveau solde
```

Secours **checkout hébergé** (si `no_route_available` ou si l'on veut proposer un moyen que notre écran ne gère pas) : `POST /checkout-sessions/` avec `country = users.country_iso2`, `currency = XOF`, `customer_phone`, `return_url`, `metadata{deposit_id}`. Comme ce point d'API **n'est pas idempotent**, on garde **une seule session ouverte par intention de dépôt** et on la réutilise. La corrélation passe par `GET /checkout-sessions/{id}/status/`, qui renvoie `transaction_id`.

Points d'attention :
- **`customer.email` est requis** par SasPay, alors que nos utilisateurs n'ont pas d'email. On envoie une adresse technique du type `u-<uuid>@pay.<domaine-vinbet>`, routée vers une boîte interne (Cloudflare Email Routing). → Hypothèse **H3**.
- **`return_url` ne sert qu'au succès** côté checkout hébergé. Après un échec, l'utilisateur reste sur la page SasPay. La PWA doit donc retrouver l'état au retour : écran `/caisse/depot/{id}` qui interroge notre API, et dépôts « en cours » visibles dans l'accueil Caisse.
- La carte bancaire (`card`) est **USD uniquement, sans pays** et nécessite `return_url`. Elle est **hors MVP**.

### 3.4 Retrait via SasPay

**Faits structurants :** `POST /payouts/initialize/` exige une **IP whitelistée** (sinon `403 ip_not_whitelisted`), une devise **strictement** cohérente avec le pays (`422 currency_country_mismatch`) et `method` + `recipient.msisdn`. Un payout `FAILED` ne se rejoue pas : il faut une nouvelle requête avec une **nouvelle** `Idempotency-Key`. Les clés API ont un **scope** `PAYIN`, `PAYOUT` ou `BOTH`.

```mermaid
stateDiagram-v2
  [*] --> REQUESTED: OTP step-up OK + fonds bloqués (grand livre)
  REQUESTED --> APPROVED: règles auto (seuil, ancienneté, mise) ou validation manuelle
  REQUESTED --> REJECTED: refus (libère les fonds)
  APPROVED --> SUBMITTING: message de file → relais Go
  SUBMITTING --> PENDING: 201 {id payout}
  SUBMITTING --> UNKNOWN: timeout / 5xx (le payout a peut-être été créé)
  UNKNOWN --> PENDING: même Idempotency-Key rejouée → réponse d'origine
  UNKNOWN --> MANUAL_REVIEW: incohérence persistante
  PENDING --> SUCCEEDED: webhook + /payouts/{id}/verify/ = SUCCESS (débit définitif)
  PENDING --> FAILED: verify = FAILED (libère les fonds)
  REJECTED --> [*]
  SUCCEEDED --> [*]
  FAILED --> [*]
```

Règles :
- **Pays et opérateur imposés** par le profil, comme pour le dépôt. Au MVP, le **bénéficiaire est le numéro vérifié du compte**, ce qui limite fortement le blanchiment et l'impact d'un vol de session.
- `Idempotency-Key = withdrawal.id` à **chaque** tentative de la même intention. Après `FAILED`, toute nouvelle tentative est une **nouvelle** demande de retrait.
- Le Worker publie dans la Queue un **ordre signé** `{withdrawal_id, amount, currency, country, method, msisdn, exp}` (HMAC avec une clé partagée Worker↔relais). Le relais revérifie la signature, l'expiration et l'appartenance à une liste blanche de pays et méthodes, puis appelle SasPay.
- `GET /payouts/{id}/verify/` n'exige **pas** d'IP whitelistée (seul `initialize` l'exige). La vérification peut donc rester dans le Worker.
- **Liquidité :** un payout débite le **wallet marchand du pays** concerné. Il faut surveiller `GET /merchant-balances/` (alerte sous un seuil) et gérer `insufficient_balance` ou `wallet_frozen`. Le retrait reste alors `APPROVED` en file, et l'utilisateur voit « En cours de traitement ».

### 3.5 Grand livre et intégrité des soldes

```sql
-- Montants en unités mineures (XOF : 1 = 1 franc, pas de décimales).
CREATE TABLE ledger_accounts (
  id        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id   uuid REFERENCES users(id),
  kind      text NOT NULL,   -- user_cash | user_withdraw_hold | house | psp_clearing | psp_fees
  currency  char(3) NOT NULL,
  balance   bigint NOT NULL DEFAULT 0,
  UNIQUE (user_id, kind, currency),
  CHECK (kind NOT IN ('user_cash','user_withdraw_hold') OR balance >= 0)
);

CREATE TABLE ledger_entries (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind            text NOT NULL,         -- deposit | withdrawal_hold | withdrawal_settle | withdrawal_release | bet_stake | bet_win
  ref_type        text NOT NULL,
  ref_id          uuid NOT NULL,
  idempotency_key text NOT NULL UNIQUE,  -- ex. 'deposit:<id>:credit'
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE ledger_postings (
  entry_id   uuid NOT NULL REFERENCES ledger_entries(id),
  account_id uuid NOT NULL REFERENCES ledger_accounts(id),
  amount     bigint NOT NULL CHECK (amount <> 0),
  PRIMARY KEY (entry_id, account_id)
);
-- + trigger de contrainte DEFERRABLE : SUM(amount) = 0 par entry_id.
-- + aucun UPDATE/DELETE sur entries/postings (REVOKE + trigger) : append-only.
```

Crédit d'un dépôt (exécuté par le consommateur de la Queue, dans **une** transaction) :

```sql
BEGIN;
UPDATE deposits SET status = 'SUCCEEDED', completed_at = now()
 WHERE id = $1 AND status = 'PENDING'
 RETURNING user_id, amount, currency;          -- 0 ligne ⇒ déjà traité : COMMIT et fin

INSERT INTO ledger_entries (kind, ref_type, ref_id, idempotency_key)
VALUES ('deposit', 'deposit', $1, 'deposit:' || $1 || ':credit')
ON CONFLICT (idempotency_key) DO NOTHING RETURNING id;

-- postings : +amount sur user_cash, -amount sur psp_clearing
-- UPDATE ledger_accounts SET balance = balance + delta ... (dans le même ordre d'ID pour éviter les deadlocks)
COMMIT;
```

Invariants vérifiés chaque nuit par cron : `Σ postings = 0`, `balance = Σ postings` par compte, et `psp_clearing` égal au total des transactions SasPay `SUCCESS` du jour (export `GET /transactions/`).

### 3.6 Webhooks : réception et traitement

```ts
// src/payments/webhook.ts — Worker (Web Crypto, pas de dépendance Node)
const TOLERANCE_S = 300;

export async function verifySasPaySignature(
  rawBody: string, sigHex: string | null, ts: string | null, secret: string,
): Promise<boolean> {
  if (!sigHex || !ts || !/^\d{9,11}$/.test(ts) || !/^[0-9a-f]{64}$/.test(sigHex)) return false;
  if (Math.abs(Date.now() / 1000 - Number(ts)) > TOLERANCE_S) return false;
  const key = await crypto.subtle.importKey(
    "raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"],
  );
  const sig = Uint8Array.from(sigHex.match(/../g)!, (h) => parseInt(h, 16));
  // crypto.subtle.verify compare en temps constant
  return crypto.subtle.verify("HMAC", key, sig, new TextEncoder().encode(`${ts}.${rawBody}`));
}

// Route : POST /api/webhooks/saspay
app.post("/api/webhooks/saspay", async (c) => {
  const raw = await c.req.text();                       // corps BRUT, jamais re-sérialisé
  const ok = await verifySasPaySignature(
    raw, c.req.header("X-Webhook-Signature") ?? null,
    c.req.header("X-Webhook-Timestamp") ?? null, c.env.SASPAY_WEBHOOK_SECRET,
  );
  if (!ok) return c.body(null, 401);
  const evt = JSON.parse(raw) as { event: string; data: { id: string; status: string } };
  // Dédoublonnage : UNIQUE (event, saspay_tx_id) ; ON CONFLICT DO NOTHING
  const inserted = await recordWebhookEvent(c.env, evt, raw);
  if (inserted) await c.env.WEBHOOK_QUEUE.send({ txId: evt.data.id, event: evt.event });
  return c.body(null, 200);                              // répondre vite (timeout SasPay : 15 s)
});
```

- Abonnements à créer **depuis le tableau de bord SasPay** (non disponible par API) : `transaction.success`, `transaction.failed`, `transaction.cancelled`. Les événements `settlement.*` sont déclarés « en cours de fiabilisation » : on ne s'appuie pas dessus.
- SasPay fait **5 tentatives** (immédiat, +30 s, +5 min, +30 min, +2 h), puis abandonne définitivement. D'où le **cron de réconciliation** : toutes les 5 min, chaque `deposit`/`withdrawal` `PENDING` de plus de 3 min est vérifié via `/verify/`, et les dépôts sans paiement après 24 h passent `EXPIRED`.
- La file (Queues) est *at-least-once* : chaque consommateur est idempotent (UPDATE conditionnel + `idempotency_key` du grand livre). Une *dead-letter queue* déclenche une alerte.

---

## 4. Décisions techniques argumentées

### 4.1 Langages par couche

| Couche / brique | Choix recommandé | Justification | Limites et risque principal |
|---|---|---|---|
| Front PWA | **TypeScript + Svelte 5** (SvelteKit en mode SPA/statique) + Vite + `vite-plugin-pwa` (Workbox) | Bundles très légers (réseaux mobiles africains), réactivité simple, réutilisation directe des tokens CSS `--vb-*` existants | Écosystème plus petit que React, recrutement un peu plus étroit |
| API / BFF | **TypeScript sur Cloudflare Workers + Hono + Valibot/Zod** | Langage natif de Workers (démarrage quasi nul), **schémas de validation partagés avec le front**, un seul langage pour une petite équipe | Compatibilité Node partielle, limites CPU par requête (à garder courtes) |
| Webhooks, tâches async | **Même Worker** + Cloudflare **Queues** + **Cron Triggers** | Rejeux, DLQ, pas d'infra en plus | *At-least-once* : idempotence obligatoire partout |
| Jeux temps réel (Crash) | **Durable Objects (TS)** + WebSocket *Hibernation* | Un objet = une salle, monothread, fait autorité sur la manche | Une salle vit dans une région : prévoir l'impact de la latence et du failover |
| Relais de payout | **Go** (bibliothèque standard `net/http`), binaire statique sur VPS à IP fixe | Binaire unique et sans dépendances, ~10 Mo de RAM, très robuste, déploiement `scp` + systemd | Second runtime à maintenir, VPS à patcher |
| Base de données | **SQL PostgreSQL** (Supabase) | Cf. 4.3 | Cf. 4.3 |
| Back-office | Même app Svelte, routes `/admin`, derrière **Cloudflare Access** + RBAC serveur | Pas de seconde application ; double barrière (Zero Trust + rôles) | Bien séparer les permissions API admin |
| Analyses ponctuelles | SQL, et Python hors production (notebooks de réconciliation) | Outil de data, pas de prod | — |

### 4.2 Go : verdict franc

- **Superflu pour l'API à ce stade.** Sur Workers, Go ne tourne qu'en **WebAssembly** (TinyGo) : la DX est médiocre, le binaire lourd et la bibliothèque standard partielle. Il n'y a aucun gain face à TypeScript natif. Choisir Go pour l'API imposerait de quitter Workers pour des conteneurs, donc plus d'infra pour 5 000 utilisateurs.
- **Pertinent pour le relais de payout.** Un service minuscule, durci, qui doit tourner sur une machine Linux avec IP fixe : c'est exactement le terrain de Go (binaire statique, `systemd` avec `DynamicUser`, aucune dépendance).
- **À reconsidérer plus tard** si : (a) le moteur de jeux temps réel dépasse ce que les Durable Objects offrent (latence multi-régions, gros volume de salles), ou (b) on migre l'API hors de Cloudflare.

### 4.3 Cloudflare D1 ou Supabase : on tranche pour **Supabase (PostgreSQL)**

| Critère | D1 (SQLite) | Supabase (PostgreSQL) |
|---|---|---|
| Volume (5 000 utilisateurs, quelques millions de lignes) | ✅ Largement suffisant (10 Go par base) | ✅ Largement suffisant |
| **Transactions interactives** (`BEGIN … SELECT … FOR UPDATE … COMMIT`) | ❌ Absentes : seulement des `batch()` atomiques, sans logique entre les requêtes | ✅ Complètes, plus verrous de ligne et `SERIALIZABLE` si besoin |
| Concurrence d'écriture (mises de Crash en rafale) | ⚠️ Un seul écrivain par base, à concevoir avec soin | ✅ MVCC |
| Contraintes avancées (trigger différé « Σ = 0 », enums, `jsonb`, append-only via `REVOKE`) | ⚠️ Partiel | ✅ |
| Sauvegardes / PITR | Time Travel 30 j | PITR (option payante) + `pg_dump` |
| Outillage back-office, reporting, audit | Limité | Riche (SQL, extensions, connecteurs BI) |
| Latence depuis un Worker | ✅ Native | ⚠️ +1 aller-retour vers la région UE, atténué par **Hyperdrive** et le *Smart Placement* |
| Coût de départ | ~0 € | ~25 $/mois (plan Pro ; le plan gratuit **se met en pause** : inacceptable en prod) |
| Verrouillage | Cloudflare | Postgres standard, portable partout |

**Décision : Supabase PostgreSQL dès le jour 1**, utilisé comme **simple Postgres managé**. Seul le Worker y accède via Hyperdrive. Data API/PostgREST désactivée, pas de clé `anon` dans le front, rôle applicatif sans `SUPERUSER`. La raison n'est pas le volume (D1 suffirait) : c'est la **sémantique transactionnelle d'un grand livre d'argent réel**. Migrer un grand livre financier plus tard est la migration la plus risquée qui soit. Mieux vaut payer 25 $/mois maintenant.

**Quand D1 redeviendrait acceptable** (critères de bascule inverses) : mode démo sans argent réel, **ou** contrainte « 100 % Cloudflare » non négociable. Dans ce cas, conditions obligatoires : (1) chaque mouvement d'argent = **un seul `batch()`** avec des `UPDATE … WHERE balance >= ?` et des triggers `RAISE(ABORT)` comme garde-fous, (2) sérialisation des écritures par utilisateur via un **Durable Object « wallet »**, (3) réconciliation nocturne stricte.

**Critères pour monter en puissance côté Postgres** (taille de compute, réplica, voire Postgres autogéré) : CPU soutenu > 70 %, p95 des transactions du grand livre > 150 ms, saturation des connexions Hyperdrive, > ~50 000 utilisateurs actifs, ou **obligation légale de localisation des données** dans un pays (cf. H8).

---

## 5. Faits, hypothèses, risques et garde-fous

### 5.1 Faits établis (doc SasPay du 6/12/2026, connaissances Cloudflare/Supabase)

| ID | Fait | Conséquence |
|---|---|---|
| F1 | API REST `https://api.saspay.me/api/v1` (sandbox : `https://sandbox-api.saspay.me/api/v1`, compte **séparé**), `Authorization: Bearer sk_live_…/sk_test_…` | Deux jeux de secrets, deux comptes, deux webhooks |
| F2 | `country` ISO2 **requis** sur softpay et payout, **optionnel** sur checkout (« présélectionne le pays ») | Pré-sélection pays garantie (D3) |
| F3 | Softpay peut renvoyer `checkout_url` (Wave, Orange Money, cartes…), qu'il **faut** suivre | La PWA gère deux issues : push ou redirection |
| F4 | `Idempotency-Key` supportée sur softpay, payout, retry et wallet-transfer ; **pas** sur `checkout-sessions` | Clés = nos IDs d'intention ; dédoublonnage maison pour le checkout |
| F5 | Payout : **IP whitelistée obligatoire** pour un appel par clé API ; devise ≠ pays → `422` | Relais à IP fixe (D4), zone XOF (D8) |
| F6 | Webhooks HMAC-SHA256 hex sur `"{timestamp}.{corps brut}"`, en-têtes `X-Webhook-Signature`, `X-Webhook-Timestamp`, `X-Webhook-Event`. Tolérance de 300 s. 5 tentatives, puis `FAILED` définitif. Configuration **depuis le dashboard seulement** | Vérification stricte + cron de réconciliation |
| F7 | Statuts paiement/payout : `PENDING`, `SUCCESS`, `FAILED` (`CANCELLED` « jamais atteint actuellement » sur le payin) | Machine d'état simple côté SasPay |
| F8 | `/verify/` revérifie toujours l'état réel côté gateway | Source de vérité avant tout crédit (D6) |
| F9 | Limite de **300 requêtes/min** par compte. `/networks/` est paginé et sans filtre pays | Mise en cache des référentiels (réseaux, tarifs) pendant ~1 h |
| F10 | Pays UEMOA couverts : BF (moov, orange), BJ (celtiis, moov, mtn), CI (moov, mtn, orange, wave), ML (mobi_cash, moov, orange), NE (airtel), SN (freemoney, orange, wave, wizall), TG (moov, togocel) | Périmètre D8 |
| F11 | Orange Money BF et CI : OTP USSD **avant** paiement (`otp`). Wizall SN et Coris BJ : OTP **après** (`/confirm-otp/`) | Écrans spécifiques par réseau, pilotés par `my-rates` |
| F12 | Sandbox : le dernier chiffre du numéro détermine le résultat (`0` succès, `1` échec, `2` solde insuffisant, `9` reste en attente) | Tests E2E déterministes |
| F13 | Un Worker Cloudflare n'a pas d'IP de sortie fixe dédiée (les IP de sortie dédiées sont une option Entreprise) | Confirme D4 |
| F14 | Le plan gratuit Supabase se met en pause après inactivité | Plan Pro obligatoire en prod |

### 5.2 Hypothèses à vérifier (avant la conception détaillée)

| ID | Hypothèse | Comment la lever |
|---|---|---|
| H1 | Sur le checkout hébergé, `country` **présélectionne** le pays mais l'utilisateur peut peut-être en changer (pas de verrouillage documenté) | Test en sandbox ; demande au support SasPay. Sans impact si le softpay reste le flux principal |
| H2 | SasPay **accepte l'activité de jeux d'argent** (KYB/KYC marchand, conditions d'usage) | **Bloquant.** Confirmation écrite + contrat avant tout développement paiement |
| H3 | Une adresse email technique `u-<uuid>@pay.<domaine>` est acceptée dans `customer.email` et n'entraîne pas d'envoi gênant | Test sandbox + question au support |
| H4 | Le corps d'un webhook est identique d'une tentative à l'autre (seul le timestamp change) | Observer les `webhook-logs` en sandbox |
| H5 | `metadata` envoyée sur softpay/checkout est restituée quelque part (le payload webhook documenté ne la contient pas) | Test sandbox. Sinon, corrélation par `id` SasPay stocké (déjà prévue) |
| H6 | Délai réel de crédit et taux d'échec par opérateur (Orange BF, Moov BF, Wave CI…) | Pilote réel à petits montants |
| H7 | Coût et délivrabilité des SMS OTP par pays et par fournisseur ; disponibilité d'un canal WhatsApp moins cher | Appel d'offres sur 2-3 fournisseurs |
| H8 | Exigences légales par pays : licence de jeux, éventuel monopole d'une loterie nationale, localisation des données, âge minimum | Document de cadrage réglementaire (§ 6, n° 1) |
| H9 | La région Supabase la plus proche offre une latence acceptable depuis l'Afrique de l'Ouest | Mesure réelle depuis plusieurs PoP Cloudflare (Abidjan, Dakar, Lagos…) |

### 5.3 Risques et garde-fous

| Risque | Gravité | Garde-fous |
|---|---|---|
| **SMS pumping / fraude OTP** (facture SMS qui explose) | Haute | Turnstile, liste blanche de pays, quotas par numéro/IP/préfixe/jour, alerte de coût, coupe-circuit global |
| Brute force OTP | Moyenne | 5 essais, TTL de 5 min, code haché et à usage unique, verrouillage progressif |
| **Recyclage de numéros** et SIM swap (prise de compte) | Haute | Retrait vers le seul numéro vérifié, step-up OTP, gel des retraits 24 h après un changement d'appareil, vérification renforcée sur un compte dormant avec solde |
| **Double crédit** (webhooks dupliqués, rejeux de file) | Critique | `UNIQUE` sur les événements, UPDATE conditionnel sur l'état, `idempotency_key` du grand livre, `/verify/` obligatoire |
| **Double payout** (retry réseau) | Critique | `Idempotency-Key = withdrawal.id`, état `UNKNOWN` sans nouvelle clé, revue manuelle |
| Webhook perdu (5 échecs) | Haute | Cron de réconciliation sur `/verify/` + rapprochement quotidien avec `GET /transactions/` |
| Webhook forgé ou rejoué | Haute | HMAC sur le corps brut, fenêtre de 300 s, comparaison en temps constant, secret dans `wrangler secret` |
| Solde négatif ou course entre mises et retrait | Critique | `CHECK (balance >= 0)`, transactions Postgres, verrouillage des comptes dans un ordre déterministe |
| Fuite de clé SasPay | Critique | Clé **PAYIN** dans le Worker, clé **PAYOUT** **seulement** dans le relais (scopes séparés). Rotation documentée, jamais dans les logs |
| Relais de payout compromis | Haute | Aucun port entrant (Tunnel sortant), Access *service token* + ordre signé HMAC avec expiration, plafonds par ordre et par jour **dans le relais**, `ufw default deny incoming`, mises à jour automatiques, systemd durci |
| Liquidité insuffisante sur le wallet marchand du pays | Moyenne | Surveillance de `/merchant-balances/`, alertes, retrait laissé en file plutôt qu'en échec |
| Dépendance unique à SasPay | Moyenne | Module `payments` derrière une interface `PaymentProvider` ; second agrégateur évaluable plus tard |
| Blanchiment (dépôt puis retrait sans jeu) | Haute | Exigence de mise minimale avant retrait, paliers KYC, seuils de revue manuelle, journal d'audit |
| **Mineurs / jeu responsable** | Haute (légal et éthique) | Déclaration 18+ à l'inscription, KYC avant le premier retrait au-delà d'un seuil, limites de dépôt, auto-exclusion, rappels de temps de jeu ; aucune mécanique de pression (cf. `docs/brand/05`) |
| Mise en cache d'un solde ou d'une donnée personnelle par le SW | Moyenne | `NetworkOnly` + `no-store` sur `/api/*`, tests automatisés du SW |
| Licence absente dans un pays cible | **Bloquante** | Aucun lancement avant le cadrage réglementaire (§ 6, n° 1) |

### 5.4 Sécurité « by design » (OWASP ASVS niveau 2 visé)

- **Entrées :** validation par schéma (Valibot/Zod) de chaque corps, paramètre et en-tête. Montants = entiers bornés. Numéros = E.164 via libphonenumber.
- **Base de données :** requêtes paramétrées uniquement, rôle applicatif sans DDL, `REVOKE UPDATE, DELETE` sur le grand livre, TLS imposé, Data API Supabase désactivée, IP Supabase restreinte si l'option est disponible.
- **HTTP :** CSP stricte (`default-src 'self'`, `connect-src` limité, `frame-ancestors 'none'`), HSTS preload, `X-Content-Type-Options`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy`. Cookie `__Host-` + vérification de `Origin` sur toute mutation (CSRF).
- **Secrets :** `wrangler secret` (Worker), fichier `EnvironmentFile` en `0600` (relais) ; jamais dans Git, jamais dans les logs (masquage des numéros dans les logs : `+226•••••12`).
- **Ports et serveur Linux (relais) :** aucun port entrant, SSH désactivé au profit de l'accès via Tunnel (ou SSH limité à une IP d'admin + clés uniquement), `unattended-upgrades`, utilisateur `DynamicUser`, `NoNewPrivileges`, `ProtectSystem=strict`, `MemoryDenyWriteExecute`.
- **Back-office :** Cloudflare Access (SSO + MFA) **et** RBAC applicatif, journal d'audit immuable de chaque action (validation de retrait, correction de solde).

---

## 6. Documents de cadrage à rédiger avant la conception

Ordre recommandé : les deux premiers sont des **go/no-go**. Inutile de concevoir des paiements si l'activité n'est ni autorisée ni acceptée par le PSP.

| # | Document | Objectif | Ce qu'il doit trancher |
|---|---|---|---|
| 1 | **Cadrage réglementaire et conformité** | Savoir où et comment on a le droit d'opérer | Pays de lancement (sous-ensemble de BF, BJ, CI, ML, NE, SN, TG), licence ou partenariat par pays, âge légal, obligations LBC/FT (paliers KYC, seuils), localisation des données, fiscalité des gains, mentions obligatoires |
| 2 | **Qualification SasPay et contrat** | Lever H2 à H6 avec preuves sandbox | Acceptation de l'activité de jeux, frais par réseau et `fee_charge_mode` (qui paie les frais ?), whitelist IP, liquidité et règlement par pays, SLA/support, comportement exact de `country` sur le checkout, email technique, plan de secours PSP |
| 3 | **PRD MVP (spécification fonctionnelle)** | Figer le périmètre utilisateur | Écrans et parcours (inscription, catalogue, caisse, historique, profil, jeu responsable), montants min/max de dépôt et retrait, messages d'erreur, ce qui est hors MVP (carte, email, multi-devise) |
| 4 | **Modèle de données et grand livre** | Garantir l'intégrité financière | Plan de comptes, écritures par opération, invariants, états et transitions de `deposits`/`withdrawals`/`bets`, conventions de montants et devises, politique de corrections manuelles |
| 5 | **Spécification paiements (dépôts, retraits, réconciliation)** | Rendre les flux argent déterministes | Machines d'état détaillées, règles d'auto-approbation des retraits, délais d'expiration, traitement des états `UNKNOWN`, cron de réconciliation, alertes, procédure de remboursement |
| 6 | **Spécification authentification, OTP et sessions** | Sécuriser l'entrée et le compte | Fournisseur SMS (+ secours), quotas, politique de step-up, gestion d'un changement de numéro, recyclage de numéros, révocation, appareils de confiance |
| 7 | **Modèle de menaces et exigences de sécurité** | Recenser attaques et contre-mesures | STRIDE par flux, exigences ASVS retenues, gestion et rotation des secrets, durcissement du relais, plan de tests d'intrusion avant lancement |
| 8 | **Spécification moteur de jeux et équité** | Encadrer les 5 jeux et le premier moteur (Crash) | RTP par jeu, RNG *provably fair* (engagement/révélation), règles de mise et plafonds de gain, gestion d'une déconnexion en cours de manche, besoin de certification RNG |
| 9 | **Jeu responsable et protection des joueurs** | Respect légal et éthique | Limites (dépôt, perte, session), auto-exclusion, rappels de réalité, signalement, contenu de l'aide, indicateurs de risque suivis |
| 10 | **ADR (Architecture Decision Records)** | Tracer les choix de ce document | ADR-001 TypeScript/Workers, ADR-002 Postgres/Supabase vs D1, ADR-003 relais Go à IP fixe, ADR-004 softpay principal + checkout en secours, ADR-005 zone XOF au lancement |
| 11 | **Spécification PWA, performance et cache** | Expérience mobile fiable sans risque | Manifeste, stratégie SW par route, budget de performance, politique de mise à jour, support iOS, langues (FR d'abord), accessibilité |
| 12 | **Back-office, support et rôles** | Opérer la plateforme au quotidien | Rôles (support, finance, admin), actions permises, double validation au-delà d'un seuil, journal d'audit, gestion du catalogue de jeux |
| 13 | **Exploitation : environnements, CI/CD, observabilité, PRA** | Tenir en production | Environnements (local, sandbox, staging, prod), pipeline et migrations, logs/métriques/alertes, runbooks incidents paiement, RPO/RTO, sauvegardes et tests de restauration |
| 14 | **Protection des données personnelles** | Conformité aux lois nationales de protection des données | Registre des traitements, durées de conservation (KYC, transactions), droits des utilisateurs, sous-traitants (SasPay, SMS, Supabase, Cloudflare), transferts hors du pays |
| 15 | **Stratégie de tests et recette** | Prouver que l'argent ne se perd pas | Tests unitaires du grand livre (propriétés/invariants), E2E avec numéros sandbox, tests de concurrence (double clic, webhooks rejoués), recette pilote à petits montants |

---

## 7. Commandes de démarrage (indicatives, après validation)

```bash
# Squelette (depuis vinbet/)
npm create cloudflare@latest app -- --framework=svelte   # Worker + assets statiques
cd app && npm i hono valibot libphonenumber-js postgres
npm i -D vite-plugin-pwa vitest @cloudflare/vitest-pool-workers

# Base Postgres via Hyperdrive (chaîne de connexion Supabase directe, TLS)
npx wrangler hyperdrive create vinbet-db --connection-string="postgres://app_user:***@db.<ref>.supabase.co:5432/postgres"

# Files et secrets (jamais en clair dans wrangler.toml)
npx wrangler queues create saspay-webhooks
npx wrangler queues create payout-orders
npx wrangler secret put SASPAY_PAYIN_KEY          # sk_test_... en staging
npx wrangler secret put SASPAY_WEBHOOK_SECRET
npx wrangler secret put PAYOUT_ORDER_HMAC_KEY
npx wrangler secret put OTP_PEPPER
npx wrangler secret put SMS_PROVIDER_KEY

# Relais de payout (VPS Debian, IP fixe) — aucun port entrant
sudo ufw default deny incoming && sudo ufw default allow outgoing && sudo ufw enable
sudo apt-get install -y unattended-upgrades cloudflared
CGO_ENABLED=0 GOOS=linux go build -trimpath -ldflags="-s -w" -o payout-relay ./cmd/payout-relay
cloudflared tunnel create vinbet-payout-relay        # puis politique Access « service token »

# Vérifier l'IP de sortie à whitelister côté SasPay
curl -s https://api.ipify.org
```
