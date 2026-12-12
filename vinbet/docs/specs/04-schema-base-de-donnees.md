# 04 — Schéma de base de données

> **Statut :** ✅ **validé par le porteur du projet le 6/12/2026** (délais OTP progressifs, 50/50 des thèmes) · **Périmètre actuel : tables des lots L1** (auth, audit) **et L2** (`games`, § 2 bis — *validé le 6/12/2026*), **plus `ledger_*` de L3 (§ 2 ter — validé et livré le 7/12/2026)**, **plus `deposits` et `webhook_events` de L4 (§ 2 quater — validé le 7/12/2026)**, **plus `withdrawals` et le step-up de `otp_challenges` de L5 (§ 2 quinquies — validé le 7/12/2026)**. **plus `game_rounds`, `bets` et `games.config` de L6 (§ 2 sexies — validé le 8/12/2026)**, **plus `game_seeds` et les colonnes d'instantané de `bets` de L7 (§ 2 septies — ✅ validé le 12/12/2026, livré)**. Les tables des autres lots **s'ajoutent à ce document au début de leur lot** (« compléments 04 », doc 17).
> **Conventions :** doc 02 § 4 (tables au pluriel, `id uuid DEFAULT gen_random_uuid()`, `created_at`/`updated_at timestamptz`, requêtes paramétrées, migrations avec section `down`, jamais modifiées après merge — DF-15).

## 1. Principes

- PostgreSQL 17 (16 tolérée en local sans Docker). Extensions : `pgcrypto` (déjà en L0).
- Les **listes métier** (pays, réseaux) ne sont **pas** dupliquées en `CHECK` SQL : source unique `packages/shared/src/countries.ts` (DF-03) ; la base impose seulement le format (`^[A-Z]{2}$`).
- Statuts : `text` + `CHECK` (évolution plus simple qu'un `enum` : ajouter une valeur = migration d'une contrainte).
- Aucune donnée sensible en clair : codes OTP, jetons et IP sont stockés **hachés** (doc 06).
- Droits : l'application se connecte avec `vinbet_app` (doc 14 § 5, créé avec l'infrastructure, I-06). Les garanties d'intégrité qui comptent (journal d'audit en ajout seul) sont portées par des **triggers**, donc valables quel que soit le rôle.

## 2. Migration `AAAAMMJJHHMMSS_auth.sql` (L1)

```sql
-- migrate:up

-- Mise à jour automatique de updated_at.
CREATE FUNCTION set_updated_at() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN NEW.updated_at = now(); RETURN NEW; END $$;

CREATE TABLE users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  phone_e164    text NOT NULL,
  country_iso2  char(2) NOT NULL,
  first_name    text,
  last_name     text,
  status        text NOT NULL DEFAULT 'PENDING_PROFILE',
  last_login_at timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT users_phone_e164_key UNIQUE (phone_e164),
  CONSTRAINT users_phone_format CHECK (phone_e164 ~ '^\+[1-9][0-9]{7,14}$'),
  CONSTRAINT users_country_format CHECK (country_iso2 ~ '^[A-Z]{2}$'),
  CONSTRAINT users_status_valid CHECK (status IN ('PENDING_PROFILE','ACTIVE','SUSPENDED')),
  CONSTRAINT users_first_name_len CHECK (first_name IS NULL OR char_length(first_name) BETWEEN 1 AND 60),
  CONSTRAINT users_last_name_len  CHECK (last_name  IS NULL OR char_length(last_name)  BETWEEN 1 AND 60),
  -- Un compte ACTIVE a toujours un nom complet.
  CONSTRAINT users_active_has_name CHECK (status = 'PENDING_PROFILE' OR (first_name IS NOT NULL AND last_name IS NOT NULL))
);
CREATE TRIGGER users_updated_at BEFORE UPDATE ON users FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Identités de connexion. Aujourd'hui : le téléphone. Email + mot de passe pourront s'ajouter
-- sans migration destructive (DF-02).
CREATE TABLE auth_identities (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  type        text NOT NULL,
  identifier  text NOT NULL,
  verified_at timestamptz NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT auth_identities_type_valid CHECK (type IN ('phone')),
  CONSTRAINT auth_identities_unique UNIQUE (type, identifier)
);
CREATE INDEX auth_identities_user_idx ON auth_identities (user_id);

CREATE TABLE otp_challenges (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  phone_e164          text NOT NULL,
  country_iso2        char(2) NOT NULL,
  purpose             text NOT NULL DEFAULT 'auth',
  code_hash           bytea NOT NULL,            -- HMAC-SHA256(OTP_PEPPER, id || ':' || code), 32 octets
  status              text NOT NULL DEFAULT 'PENDING',
  attempts            smallint NOT NULL DEFAULT 0,
  max_attempts        smallint NOT NULL DEFAULT 5,
  ip_hash             bytea NOT NULL,            -- HMAC-SHA256(OTP_PEPPER, 'ip:' || ip), jamais l'IP
  expires_at          timestamptz NOT NULL,
  resend_available_at timestamptz NOT NULL,
  verified_at         timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT otp_phone_format   CHECK (phone_e164 ~ '^\+[1-9][0-9]{7,14}$'),
  CONSTRAINT otp_purpose_valid  CHECK (purpose IN ('auth')),          -- 'withdrawal' ajouté en L5
  CONSTRAINT otp_status_valid   CHECK (status IN ('PENDING','VERIFIED','EXPIRED','LOCKED','SUPERSEDED')),
  CONSTRAINT otp_code_hash_len  CHECK (octet_length(code_hash) = 32),
  CONSTRAINT otp_ip_hash_len    CHECK (octet_length(ip_hash) = 32),
  CONSTRAINT otp_attempts_range CHECK (attempts BETWEEN 0 AND max_attempts),
  CONSTRAINT otp_expiry_after_creation CHECK (expires_at > created_at),
  CONSTRAINT otp_verified_consistent CHECK ((status = 'VERIFIED') = (verified_at IS NOT NULL))
);
-- Un seul défi actif par numéro et par usage.
CREATE UNIQUE INDEX otp_one_pending_per_phone ON otp_challenges (phone_e164, purpose) WHERE status = 'PENDING';
-- Délais progressifs (comptages glissants par numéro et par IP).
CREATE INDEX otp_phone_created_idx   ON otp_challenges (phone_e164, created_at DESC);
CREATE INDEX otp_ip_created_idx      ON otp_challenges (ip_hash, created_at DESC);
CREATE INDEX otp_created_idx         ON otp_challenges (created_at);   -- purge

CREATE TABLE sessions (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id             uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  token_hash          bytea NOT NULL,            -- SHA-256 du jeton de 256 bits, 32 octets
  created_at          timestamptz NOT NULL DEFAULT now(),
  last_seen_at        timestamptz NOT NULL DEFAULT now(),
  idle_expires_at     timestamptz NOT NULL,      -- +7 jours glissants, plafonné à absolute_expires_at
  absolute_expires_at timestamptz NOT NULL,      -- +30 jours
  revoked_at          timestamptz,
  revoked_reason      text,
  user_agent          text,                      -- tronqué à 200 caractères
  ip_hash             bytea,
  CONSTRAINT sessions_token_hash_key UNIQUE (token_hash),
  CONSTRAINT sessions_token_hash_len CHECK (octet_length(token_hash) = 32),
  CONSTRAINT sessions_idle_le_absolute CHECK (idle_expires_at <= absolute_expires_at),
  CONSTRAINT sessions_revoked_reason_valid CHECK (revoked_reason IS NULL OR revoked_reason IN ('logout','suspended','admin','rotated')),
  CONSTRAINT sessions_revoked_consistent CHECK ((revoked_at IS NULL) = (revoked_reason IS NULL))
);
CREATE INDEX sessions_user_idx     ON sessions (user_id) WHERE revoked_at IS NULL;
CREATE INDEX sessions_purge_idx    ON sessions (absolute_expires_at);

-- Journal d'audit : ajout seul, garanti par trigger (valable pour tout rôle, y compris le propriétaire).
CREATE TABLE audit_log (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  at           timestamptz NOT NULL DEFAULT now(),
  actor_type   text NOT NULL,                    -- 'user' | 'system' | 'admin'
  actor_id     uuid,
  action       text NOT NULL,                    -- ex. 'auth.login'
  subject_type text,
  subject_id   uuid,
  request_id   text,
  metadata     jsonb NOT NULL DEFAULT '{}'::jsonb,   -- JAMAIS de secret, d'OTP ni de numéro en clair
  CONSTRAINT audit_actor_type_valid CHECK (actor_type IN ('user','system','admin')),
  CONSTRAINT audit_action_format CHECK (action ~ '^[a-z_]+(\.[a-z_]+)+$')
);
CREATE INDEX audit_subject_idx ON audit_log (subject_type, subject_id, at DESC);
CREATE INDEX audit_action_idx  ON audit_log (action, at DESC);
CREATE FUNCTION audit_log_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'audit_log est en ajout seul (% interdit)', TG_OP; END $$;
CREATE TRIGGER audit_log_no_update BEFORE UPDATE OR DELETE ON audit_log FOR EACH ROW EXECUTE FUNCTION audit_log_append_only();
CREATE TRIGGER audit_log_no_truncate BEFORE TRUNCATE ON audit_log FOR EACH STATEMENT EXECUTE FUNCTION audit_log_append_only();

-- migrate:down
DROP TABLE audit_log;
DROP FUNCTION audit_log_append_only();
DROP TABLE sessions;
DROP TABLE otp_challenges;
DROP TABLE auth_identities;
DROP TABLE users;
DROP FUNCTION set_updated_at();
```

## 2 bis. Migration `AAAAMMJJHHMMSS_games.sql` (L2)

Le catalogue vit **en base** : changer un nom, un ordre ou un statut est un `UPDATE`, sans redéploiement. Les 5 jeux sont des **données de référence** insérées par la migration elle-même (la production en a besoin ; `db:seed` est réservé au local).

```sql
-- migrate:up
CREATE TABLE games (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug           text NOT NULL,
  name           text NOT NULL,
  tagline        text NOT NULL,                 -- une phrase de présentation, sans promesse de gain
  engine_type    text NOT NULL,                 -- 'crash' | 'dice' | 'wheel' | 'coinflip' | 'mines' (liste dans packages/shared ; PAS de CHECK : un type inconnu ne casse rien)
  status         text NOT NULL DEFAULT 'coming_soon',
  sort_order     integer NOT NULL DEFAULT 100,
  thumbnail_path text,                          -- chemin local servi par la PWA (ex. '/games/envol.webp') ; NULL = vignette provisoire générée
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT games_slug_key UNIQUE (slug),
  CONSTRAINT games_slug_format CHECK (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND char_length(slug) BETWEEN 2 AND 40),
  CONSTRAINT games_name_len CHECK (char_length(name) BETWEEN 1 AND 60),
  CONSTRAINT games_tagline_len CHECK (char_length(tagline) BETWEEN 1 AND 140),
  CONSTRAINT games_engine_format CHECK (engine_type ~ '^[a-z][a-z0-9_]{1,29}$'),
  CONSTRAINT games_status_valid CHECK (status IN ('hidden','coming_soon','live','maintenance')),
  CONSTRAINT games_thumbnail_format CHECK (thumbnail_path IS NULL OR (thumbnail_path ~ '^/[A-Za-z0-9._/-]{1,200}$' AND thumbnail_path !~ '\.\.' AND thumbnail_path !~ '^//'))
);
CREATE INDEX games_sort_idx ON games (sort_order, name);
CREATE TRIGGER games_updated_at BEFORE UPDATE ON games FOR EACH ROW EXECUTE FUNCTION set_updated_at();

INSERT INTO games (slug, name, tagline, engine_type, sort_order) VALUES
  ('envol',            'Envol',            'Une fusée décolle : encaissez avant qu''elle ne s''envole.', 'crash',    10),
  ('des-duel',         'Dés Duel',         'Lancez vos dés face à ceux de la banque.',                    'dice',     20),
  ('la-roue',          'La Roue',          'Faites tourner la roue et découvrez votre multiplicateur.',   'wheel',    30),
  ('pile-ou-face',     'Pile ou Face',     'Choisissez un côté, la pièce décide.',                        'coinflip', 40),
  ('chasse-au-tresor', 'Chasse au trésor', 'Révélez les cases, évitez les pièges, encaissez quand vous voulez.', 'mines', 50);

-- migrate:down
DROP TABLE games;
```

Tous les jeux démarrent en `coming_soon`. Les textes ci-dessus sont des **placeholders de marque** (DF-05) : le porteur du projet peut les changer par un simple `UPDATE`.

### Statuts de `games.status`

| Statut | Listé par `GET /api/games` | Page `/jeux/<slug>` |
|---|---|---|
| `hidden` | non (`GET /api/games/<slug>` → 404) | introuvable |
| `coming_soon` | oui, badge « Bientôt » | « Bientôt disponible » |
| `maintenance` | oui, badge « En maintenance » | « En maintenance » |
| `live` | oui, bouton « Jouer » | le moteur du jeu s'il existe, sinon repli « Bientôt disponible » |

Règles d'usage : aucune donnée personnelle dans `games` ; aucune suppression de ligne (on passe en `hidden`) ; `slug` jamais modifié après mise en ligne (il fait partie des URL).

## 2 ter. Migration `20261206150000_ledger.sql` (L3) — validée et livrée

Grand livre en partie double, ajout seul (DF-30). Règles métier et écritures exactes : **doc 07**. Ici : le schéma et les garanties portées par la base. Convention de signe : une ligne positive augmente le solde du compte, une ligne négative le diminue.

```sql
-- migrate:up
CREATE TABLE ledger_accounts (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid REFERENCES users(id) ON DELETE RESTRICT,   -- NULL pour les comptes système
  kind       text NOT NULL,
  currency   char(3) NOT NULL DEFAULT 'XOF',
  balance    bigint NOT NULL DEFAULT 0,                      -- tenu par le trigger ledger_apply_posting, jamais par le code
  version    bigint NOT NULL DEFAULT 0,                      -- nombre de lignes postées sur ce compte
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ledger_accounts_kind_valid CHECK (kind IN ('user_cash','user_withdraw_hold','house','psp_clearing','psp_fees','adjustment')),
  CONSTRAINT ledger_accounts_currency CHECK (currency = 'XOF'),
  CONSTRAINT ledger_accounts_owner CHECK ((kind IN ('user_cash','user_withdraw_hold')) = (user_id IS NOT NULL)),
  CONSTRAINT ledger_accounts_nonneg CHECK (kind NOT IN ('user_cash','user_withdraw_hold') OR balance >= 0),
  CONSTRAINT ledger_accounts_version_nonneg CHECK (version >= 0)
);
CREATE UNIQUE INDEX ledger_accounts_user_kind_key   ON ledger_accounts (user_id, kind) WHERE user_id IS NOT NULL;
CREATE UNIQUE INDEX ledger_accounts_system_kind_key ON ledger_accounts (kind)          WHERE user_id IS NULL;

CREATE TABLE ledger_entries (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind            text NOT NULL,
  ref_type        text NOT NULL,                             -- 'deposit' | 'withdrawal' | 'bet' | 'adjustment'
  ref_id          uuid NOT NULL,
  idempotency_key text NOT NULL,
  note            text,                                      -- obligatoire pour un ajustement, sans donnée personnelle
  created_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT ledger_entries_idempotency_key UNIQUE (idempotency_key),
  CONSTRAINT ledger_entries_kind_valid CHECK (kind IN ('deposit','withdrawal_hold','withdrawal_settle','withdrawal_release','bet_stake','bet_win','bet_refund','adjustment')),
  CONSTRAINT ledger_entries_ref_type_format CHECK (ref_type ~ '^[a-z_]{2,30}$'),
  CONSTRAINT ledger_entries_idem_format CHECK (char_length(idempotency_key) <= 100 AND idempotency_key ~ '^[a-z_]+:[A-Za-z0-9-]{1,64}(:[a-z_]+)?$'),
  CONSTRAINT ledger_entries_note_len CHECK (note IS NULL OR char_length(note) BETWEEN 1 AND 200),
  CONSTRAINT ledger_entries_adjustment_note CHECK (kind <> 'adjustment' OR note IS NOT NULL)
);
CREATE INDEX ledger_entries_ref_idx ON ledger_entries (ref_type, ref_id);

CREATE TABLE ledger_postings (
  entry_id      uuid   NOT NULL REFERENCES ledger_entries(id),
  account_id    uuid   NOT NULL REFERENCES ledger_accounts(id),
  amount        bigint NOT NULL,
  balance_after bigint NOT NULL,                             -- renseigné par le trigger ledger_apply_posting
  account_seq   bigint NOT NULL,                             -- rang de la ligne dans son compte (1, 2, 3…), renseigné par le trigger
  PRIMARY KEY (entry_id, account_id),
  CONSTRAINT ledger_postings_amount_valid CHECK (amount <> 0 AND abs(amount) <= 1000000000000),
  CONSTRAINT ledger_postings_account_seq_key UNIQUE (account_id, account_seq)   -- sert aussi l'historique (parcours inverse)
);

-- 1. Le solde ne change QUE par l'insertion d'une ligne (même transaction, même verrou).
CREATE FUNCTION ledger_apply_posting() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  UPDATE ledger_accounts SET balance = balance + NEW.amount, version = version + 1
   WHERE id = NEW.account_id
   RETURNING balance, version INTO NEW.balance_after, NEW.account_seq;
  IF NOT FOUND THEN RAISE EXCEPTION 'compte du grand livre inconnu'; END IF;
  RETURN NEW;                                                -- balance < 0 sur un compte joueur : 23514 ledger_accounts_nonneg
END $$;
CREATE TRIGGER ledger_postings_apply BEFORE INSERT ON ledger_postings FOR EACH ROW EXECUTE FUNCTION ledger_apply_posting();

-- 2. Un compte ne se modifie que depuis le trigger ci-dessus (profondeur 2), et seuls balance/version changent.
CREATE FUNCTION ledger_accounts_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'UPDATE' THEN RAISE EXCEPTION 'ledger_accounts : % interdit', TG_OP; END IF;
  IF pg_trigger_depth() < 2 THEN RAISE EXCEPTION 'ledger_accounts : le solde ne change que par ledger_postings'; END IF;
  IF NEW.id <> OLD.id OR NEW.user_id IS DISTINCT FROM OLD.user_id OR NEW.kind <> OLD.kind
     OR NEW.currency <> OLD.currency OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'ledger_accounts : identité du compte immuable';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER ledger_accounts_guard_row BEFORE UPDATE OR DELETE ON ledger_accounts FOR EACH ROW EXECUTE FUNCTION ledger_accounts_guard();
CREATE TRIGGER ledger_accounts_no_truncate BEFORE TRUNCATE ON ledger_accounts FOR EACH STATEMENT EXECUTE FUNCTION ledger_accounts_guard();

-- 3. Écritures et lignes : ajout seul, pour tout rôle (propriétaire compris).
CREATE FUNCTION ledger_append_only() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION '% est en ajout seul (% interdit)', TG_TABLE_NAME, TG_OP; END $$;
CREATE TRIGGER ledger_entries_append_only  BEFORE UPDATE OR DELETE ON ledger_entries  FOR EACH ROW EXECUTE FUNCTION ledger_append_only();
CREATE TRIGGER ledger_entries_no_truncate  BEFORE TRUNCATE ON ledger_entries  FOR EACH STATEMENT EXECUTE FUNCTION ledger_append_only();
CREATE TRIGGER ledger_postings_append_only BEFORE UPDATE OR DELETE ON ledger_postings FOR EACH ROW EXECUTE FUNCTION ledger_append_only();
CREATE TRIGGER ledger_postings_no_truncate BEFORE TRUNCATE ON ledger_postings FOR EACH STATEMENT EXECUTE FUNCTION ledger_append_only();

-- 4. Équilibre, vérifié au COMMIT : Σ lignes = 0, ≥ 2 lignes, une seule devise, par écriture.
CREATE FUNCTION ledger_check_entry() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v_entry uuid; v_sum numeric; v_count bigint; v_cur bigint;
BEGIN
  IF TG_TABLE_NAME = 'ledger_entries' THEN v_entry := NEW.id; ELSE v_entry := NEW.entry_id; END IF;
  SELECT coalesce(sum(p.amount), 0), count(*), count(DISTINCT a.currency)
    INTO v_sum, v_count, v_cur
    FROM ledger_postings p JOIN ledger_accounts a ON a.id = p.account_id
   WHERE p.entry_id = v_entry;
  IF v_sum <> 0 THEN RAISE EXCEPTION 'écriture % déséquilibrée', v_entry; END IF;
  IF v_count < 2 THEN RAISE EXCEPTION 'écriture % : moins de 2 lignes', v_entry; END IF;
  IF v_cur <> 1 THEN RAISE EXCEPTION 'écriture % : devises mélangées', v_entry; END IF;
  RETURN NULL;
END $$;
CREATE CONSTRAINT TRIGGER ledger_entries_balanced  AFTER INSERT ON ledger_entries  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION ledger_check_entry();
CREATE CONSTRAINT TRIGGER ledger_postings_balanced AFTER INSERT ON ledger_postings DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION ledger_check_entry();

-- 5. Comptes système (données de référence) et comptes des joueurs (par la base : aucun utilisateur sans comptes).
INSERT INTO ledger_accounts (kind) VALUES ('house'), ('psp_clearing'), ('psp_fees'), ('adjustment');
CREATE FUNCTION ledger_create_user_accounts() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO ledger_accounts (user_id, kind) VALUES (NEW.id, 'user_cash'), (NEW.id, 'user_withdraw_hold') ON CONFLICT DO NOTHING;
  RETURN NULL;
END $$;
CREATE TRIGGER users_ledger_accounts AFTER INSERT ON users FOR EACH ROW EXECUTE FUNCTION ledger_create_user_accounts();
INSERT INTO ledger_accounts (user_id, kind)                  -- utilisateurs déjà existants
  SELECT u.id, k FROM users u CROSS JOIN unnest(ARRAY['user_cash','user_withdraw_hold']) AS k ON CONFLICT DO NOTHING;

-- migrate:down
-- Destructeur : réservé au local et aux tests, jamais en production.
DROP TRIGGER users_ledger_accounts ON users;
DROP FUNCTION ledger_create_user_accounts();
DROP TABLE ledger_postings;
DROP TABLE ledger_entries;
DROP TABLE ledger_accounts;
DROP FUNCTION ledger_check_entry();
DROP FUNCTION ledger_append_only();
DROP FUNCTION ledger_accounts_guard();
DROP FUNCTION ledger_apply_posting();
```

Pourquoi un `account_seq` plutôt qu'une date : deux transactions qui touchent le même compte se **sérialisent** (verrou de ligne) ; l'ordre de leurs lignes est donc total et sans trou par compte, alors que `created_at` (début de transaction) peut être dans un autre ordre. L'historique et la pagination s'appuient sur `account_seq` ; il ne révèle pas le volume global de la plateforme.

Les droits SQL du rôle applicatif (`REVOKE …`) sont posés à la création de l'infrastructure (doc 07 § 10) ; les triggers ci-dessus valent déjà pour tout rôle.

## 2 quater. Migration `20261207100000_deposits.sql` (L4) — validée

Dépôts SasPay et webhooks reçus. Règles métier, états et transitions : **doc 08 §§ 4 à 9**. Ici : le schéma et les garanties portées par la base (même philosophie que le grand livre : la base refuse ce que le code ne doit jamais faire). Aucune clé étrangère du grand livre vers `deposits` : le lien est `ledger_entries.ref_type = 'deposit'` et `ref_id = deposits.id` (doc 07), plus `deposits.ledger_entry_id`.

```sql
-- migrate:up
CREATE TABLE deposits (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id             uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  client_key          uuid NOT NULL,                          -- Idempotency-Key envoyée par le joueur
  request_hash        bytea NOT NULL,                         -- sha256(method|network|amount|payer_phone) : détecte une clé rejouée avec un autre corps
  payer_phone         text NOT NULL,                          -- numéro débité, saisi par le joueur (E.164) : envoyé à SasPay, jamais journalisé en clair
  method              text NOT NULL,                          -- 'softpay' | 'checkout' (repli, doc 08 § 9)
  network             text,                                   -- code SasPay ; NULL seulement pour 'checkout'
  amount              bigint NOT NULL,                        -- XOF entier = montant crédité
  status              text NOT NULL DEFAULT 'INITIATING',
  reason              text,                                   -- motif d'un FAILED ou d'un REVIEW
  saspay_payment_id   uuid,                                   -- id de transaction SasPay (une fois connu)
  provider_session_id uuid,                                   -- id de session de checkout (repli)
  redirect_url        text,                                   -- checkout_url renvoyée par SasPay (https:)
  provider_reference  text,                                   -- external_reference de /verify/
  debited_amount      bigint,                                 -- ce que le joueur a payé (montant + frais), après /verify/
  fee_amount          bigint,                                 -- debited_amount − amount
  otp_attempts        smallint NOT NULL DEFAULT 0,            -- confirm-otp (réseaux after_push)
  otp_confirmed_at    timestamptz,                            -- confirm-otp accepté par SasPay (le crédit, lui, attend /verify/)
  ledger_entry_id     uuid REFERENCES ledger_entries(id),
  expires_at          timestamptz,
  last_verified_at    timestamptz,
  credited_at         timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT deposits_client_key UNIQUE (user_id, client_key),
  CONSTRAINT deposits_saspay_payment_id_key UNIQUE (saspay_payment_id),
  CONSTRAINT deposits_provider_session_id_key UNIQUE (provider_session_id),
  CONSTRAINT deposits_method_valid CHECK (method IN ('softpay','checkout')),
  CONSTRAINT deposits_status_valid CHECK (status IN ('INITIATING','PENDING','CREDITED','FAILED','EXPIRED','REVIEW')),
  CONSTRAINT deposits_network_format CHECK (network IS NULL OR network ~ '^[a-z]+(_[a-z]+)?$'),
  CONSTRAINT deposits_network_by_method CHECK ((method = 'softpay') = (network IS NOT NULL)),
  CONSTRAINT deposits_amount_valid CHECK (amount > 0 AND amount <= 1000000000),      -- borne technique ; min/max métier dans l'application (doc 08 § 1)
  CONSTRAINT deposits_request_hash_len CHECK (octet_length(request_hash) = 32),
  CONSTRAINT deposits_payer_phone_format CHECK (payer_phone ~ '^\+[1-9][0-9]{7,14}$'),
  CONSTRAINT deposits_redirect_url_len CHECK (redirect_url IS NULL OR char_length(redirect_url) <= 2048),
  CONSTRAINT deposits_reason_valid CHECK (reason IS NULL OR reason IN (
    'initiation_failed','initiation_timeout','provider_failed','provider_cancelled',
    'amount_mismatch','net_mismatch','currency_mismatch','direction_mismatch','decimal_amount','late_success_after_failure')),
  CONSTRAINT deposits_reason_by_status CHECK ((status IN ('FAILED','REVIEW')) = (reason IS NOT NULL)),
  CONSTRAINT deposits_pending_has_expiry CHECK (status <> 'PENDING' OR expires_at IS NOT NULL),
  CONSTRAINT deposits_pending_has_provider_id CHECK (status NOT IN ('PENDING','CREDITED') OR saspay_payment_id IS NOT NULL OR provider_session_id IS NOT NULL),
  CONSTRAINT deposits_credited_complete CHECK ((status = 'CREDITED') = (ledger_entry_id IS NOT NULL AND credited_at IS NOT NULL AND saspay_payment_id IS NOT NULL AND debited_amount IS NOT NULL AND fee_amount IS NOT NULL)),
  CONSTRAINT deposits_fee_valid CHECK (fee_amount IS NULL OR (debited_amount IS NOT NULL AND fee_amount = debited_amount - amount AND fee_amount >= 0)),
  CONSTRAINT deposits_otp_attempts_range CHECK (otp_attempts BETWEEN 0 AND 3)
);
CREATE INDEX deposits_user_created_idx ON deposits (user_id, created_at DESC);
CREATE INDEX deposits_payer_created_idx ON deposits (payer_phone, created_at DESC);   -- limite par numéro débité (doc 08 § 2)
CREATE INDEX deposits_unsettled_idx    ON deposits (status, created_at) WHERE status IN ('INITIATING','PENDING','EXPIRED');

-- Garde : colonnes immuables, transitions de la machine d'état (doc 08 § 4), états finaux figés, ni DELETE ni TRUNCATE.
CREATE FUNCTION deposits_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'UPDATE' THEN RAISE EXCEPTION 'deposits : % interdit', TG_OP; END IF;
  IF NEW.id <> OLD.id OR NEW.user_id <> OLD.user_id OR NEW.client_key <> OLD.client_key
     OR NEW.request_hash <> OLD.request_hash OR NEW.payer_phone <> OLD.payer_phone OR NEW.method <> OLD.method
     OR NEW.network IS DISTINCT FROM OLD.network OR NEW.amount <> OLD.amount OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'deposits : colonne immuable';
  END IF;
  IF (OLD.saspay_payment_id IS NOT NULL AND NEW.saspay_payment_id IS DISTINCT FROM OLD.saspay_payment_id)
     OR (OLD.provider_session_id IS NOT NULL AND NEW.provider_session_id IS DISTINCT FROM OLD.provider_session_id) THEN
    RAISE EXCEPTION 'deposits : identifiant SasPay déjà posé';
  END IF;
  IF NEW.status <> OLD.status AND NOT (
        (OLD.status = 'INITIATING' AND NEW.status IN ('PENDING','FAILED'))
     OR (OLD.status = 'PENDING'    AND NEW.status IN ('CREDITED','FAILED','EXPIRED','REVIEW'))
     OR (OLD.status = 'EXPIRED'    AND NEW.status IN ('CREDITED','REVIEW'))
     OR (OLD.status = 'FAILED'     AND NEW.status = 'REVIEW')) THEN
    RAISE EXCEPTION 'deposits : transition % -> % interdite', OLD.status, NEW.status;
  END IF;
  IF NEW.status = OLD.status AND OLD.status IN ('CREDITED','FAILED','REVIEW')
     AND (to_jsonb(NEW) - 'updated_at' - 'last_verified_at') IS DISTINCT FROM (to_jsonb(OLD) - 'updated_at' - 'last_verified_at') THEN
    RAISE EXCEPTION 'deposits : état final figé (%)', OLD.status;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;
CREATE TRIGGER deposits_guard_row         BEFORE UPDATE OR DELETE ON deposits FOR EACH ROW       EXECUTE FUNCTION deposits_guard();
CREATE TRIGGER deposits_guard_no_truncate BEFORE TRUNCATE         ON deposits FOR EACH STATEMENT EXECUTE FUNCTION deposits_guard();

-- Webhooks SasPay reçus et authentifiés : dédoublonnage et trace (aucun corps conservé, aucune donnée personnelle).
CREATE TABLE webhook_events (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  dedupe_key        text NOT NULL,                            -- '<event>:<data.id>'
  event             text NOT NULL,
  saspay_payment_id uuid NOT NULL,
  body_sha256       bytea NOT NULL,
  signed_at         timestamptz NOT NULL,                     -- X-Webhook-Timestamp
  attempts          integer NOT NULL DEFAULT 1,               -- livraisons reçues (SasPay en fait jusqu'à 5)
  enqueued_at       timestamptz,                              -- NULL tant que la mise en file n'a pas réussi
  processed_at      timestamptz,
  outcome           text,
  received_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT webhook_events_dedupe_key_key UNIQUE (dedupe_key),
  CONSTRAINT webhook_events_event_format CHECK (event ~ '^transaction\.[a-z_]{1,30}$'),
  CONSTRAINT webhook_events_dedupe_len CHECK (char_length(dedupe_key) <= 100),
  CONSTRAINT webhook_events_sha_len CHECK (octet_length(body_sha256) = 32),
  CONSTRAINT webhook_events_outcome_valid CHECK (outcome IS NULL OR outcome IN ('settled','unknown_payment','ignored'))
);
CREATE INDEX webhook_events_received_idx ON webhook_events (received_at);

-- migrate:down
-- Destructeur : réservé au local et aux tests, jamais en production.
DROP TABLE webhook_events;
DROP TABLE deposits;
DROP FUNCTION deposits_guard();
```

Notes :
- **`amount` est le montant crédité** ; `debited_amount` (ce que le joueur a payé, frais compris) et `fee_amount` ne sont connus qu'après `/verify/` `SUCCESS`. Le minimum (2 000) et le maximum (1 000 000) du doc 08 § 1 sont des **paramètres de l'application** (`packages/shared/src/limits.ts`), pas des contraintes SQL (changer un plafond ne doit pas exiger une migration) ; la base ne garde que la borne technique de 10⁹.
- **`request_hash`** = `sha256("<method>|<network>|<amount>|<payer_phone>")` : une `Idempotency-Key` rejouée avec un autre corps est détectée (`409 idempotency_conflict`) sans stocker la requête.
- **`payer_phone`** est le numéro que le joueur a saisi (pré-rempli avec celui du compte, doc 08 § 2) : il doit être conservé tel quel pour rejouer l'appel SasPay avec la même clé et pour limiter les dépôts par numéro. C'est une donnée personnelle : jamais dans les logs ni l'audit en clair (`maskPhone`), jamais renvoyée en clair au front (le joueur en voit une version masquée).
- `webhook_events` ne contient **ni corps ni numéro** : seulement de quoi dédoublonner et tracer (`body_sha256`). `outcome = 'ignored'` est réservé aux messages sans effet (dépôt déjà final).
- Les `REVOKE` du rôle applicatif sur `deposits` (aucun `DELETE`) rejoignent ceux du grand livre à la création de l'infrastructure (I-06) ; les triggers valent déjà pour tout rôle.

## 2 quinquies. Migration `…_withdrawals.sql` (L5) — validée

Retraits et défis OTP de step-up. Règles métier, états, relais : **doc 08 §§ 16 à 27**. Même philosophie que `deposits` : la base refuse ce que le code ne doit jamais faire. Lien avec le grand livre : `ledger_entries.ref_type = 'withdrawal'`, `ref_id = withdrawals.id` (doc 07) ; `withdrawals.hold_entry_id` / `final_entry_id` pointent les écritures. L'`id` du retrait est obtenu par `SELECT gen_random_uuid()` **dans la transaction de création**, avant d'écrire le blocage.

```sql
-- migrate:up
-- Step-up : le défi du retrait est lié au joueur et à l'intention (réseau + montant).
ALTER TABLE otp_challenges
  ADD COLUMN user_id     uuid REFERENCES users(id) ON DELETE RESTRICT,
  ADD COLUMN intent_hash bytea,                                   -- sha256('withdrawal|<network>|<amount>')
  DROP CONSTRAINT otp_purpose_valid,
  ADD CONSTRAINT otp_purpose_valid CHECK (purpose IN ('auth','withdrawal')),
  ADD CONSTRAINT otp_intent_len CHECK (intent_hash IS NULL OR octet_length(intent_hash) = 32),
  ADD CONSTRAINT otp_withdrawal_bound CHECK ((purpose = 'withdrawal') = (user_id IS NOT NULL AND intent_hash IS NOT NULL));

CREATE TABLE withdrawals (
  id                 uuid PRIMARY KEY,                            -- fourni par l'appelant (gen_random_uuid() de la même transaction)
  user_id            uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  client_key         uuid NOT NULL,                               -- Idempotency-Key envoyée par le joueur
  request_hash       bytea NOT NULL,                              -- sha256('withdrawal|<network>|<amount>')
  otp_challenge_id   uuid NOT NULL REFERENCES otp_challenges(id),
  beneficiary_phone  text NOT NULL,                               -- numéro VÉRIFIÉ du compte à la demande (E.164) ; jamais saisi
  country            char(2) NOT NULL,
  network            text NOT NULL,                               -- code SasPay choisi par le joueur
  amount             bigint NOT NULL,                             -- XOF entier = montant bloqué puis réglé
  status             text NOT NULL DEFAULT 'HELD',
  approval           text,                                        -- 'auto' | 'manual'
  approved_by        text,                                        -- nom de l'approbateur (manuel) ; NULL si auto
  approved_at        timestamptz,
  reason             text,                                        -- motif d'un FAILED, REJECTED ou REVIEW
  anomaly            text,                                        -- écart constaté à SUCCESS (le retrait reste PAID)
  attempts           smallint NOT NULL DEFAULT 0,                 -- tentatives d'envoi au relais
  last_attempt_at    timestamptz,
  enqueued_at        timestamptz,                                 -- dernière mise en file de l'ordre
  saspay_payout_id   uuid,
  provider_reference text,
  net_amount         bigint,                                      -- ce que le bénéficiaire reçoit (après /verify/)
  fee_amount         bigint,                                      -- amount − net_amount
  hold_entry_id      uuid NOT NULL REFERENCES ledger_entries(id),
  final_entry_id     uuid REFERENCES ledger_entries(id),          -- règlement (PAID) ou libération (FAILED/REJECTED/CANCELLED)
  last_verified_at   timestamptz,
  finalized_at       timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  updated_at         timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT withdrawals_client_key UNIQUE (user_id, client_key),
  CONSTRAINT withdrawals_otp_challenge_key UNIQUE (otp_challenge_id),
  CONSTRAINT withdrawals_saspay_payout_id_key UNIQUE (saspay_payout_id),
  CONSTRAINT withdrawals_status_valid CHECK (status IN ('HELD','APPROVED','SENDING','PENDING','UNKNOWN','PAID','FAILED','REJECTED','CANCELLED','REVIEW')),
  CONSTRAINT withdrawals_network_format CHECK (network ~ '^[a-z]+(_[a-z]+)?$'),
  CONSTRAINT withdrawals_amount_valid CHECK (amount > 0 AND amount <= 1000000000),   -- borne technique ; min/max métier dans l'application (doc 08 § 16)
  CONSTRAINT withdrawals_request_hash_len CHECK (octet_length(request_hash) = 32),
  CONSTRAINT withdrawals_phone_format CHECK (beneficiary_phone ~ '^\+[1-9][0-9]{7,14}$'),
  CONSTRAINT withdrawals_approval_valid CHECK (approval IS NULL OR approval IN ('auto','manual')),
  CONSTRAINT withdrawals_approval_complete CHECK ((approval IS NULL) = (approved_at IS NULL) AND (approval = 'manual') = (approved_by IS NOT NULL)),
  CONSTRAINT withdrawals_reason_valid CHECK (reason IS NULL OR reason IN (
    'provider_rejected','provider_failed','manual_rejected','cancelled_by_player','stuck_unknown','direction_mismatch','currency_mismatch','late_success_after_failure')),
  CONSTRAINT withdrawals_anomaly_valid CHECK (anomaly IS NULL OR anomaly IN ('net_mismatch','currency_mismatch','direction_mismatch','decimal_amount')),
  CONSTRAINT withdrawals_reason_by_status CHECK ((status IN ('FAILED','REJECTED','CANCELLED','REVIEW')) = (reason IS NOT NULL)),
  CONSTRAINT withdrawals_active_approved CHECK (status IN ('HELD','REJECTED','CANCELLED') OR approval IS NOT NULL OR status IN ('FAILED','REVIEW')),
  CONSTRAINT withdrawals_pending_has_payout CHECK (status NOT IN ('PENDING','PAID') OR saspay_payout_id IS NOT NULL),
  CONSTRAINT withdrawals_paid_complete CHECK ((status = 'PAID') = (final_entry_id IS NOT NULL AND net_amount IS NOT NULL AND fee_amount IS NOT NULL AND finalized_at IS NOT NULL) OR status IN ('FAILED','REJECTED','CANCELLED','REVIEW')),
  CONSTRAINT withdrawals_released_complete CHECK (status NOT IN ('FAILED','REJECTED','CANCELLED') OR (final_entry_id IS NOT NULL AND finalized_at IS NOT NULL)),
  CONSTRAINT withdrawals_fee_valid CHECK (fee_amount IS NULL OR (net_amount IS NOT NULL AND fee_amount = amount - net_amount AND fee_amount >= 0)),
  CONSTRAINT withdrawals_attempts_range CHECK (attempts >= 0)
);
CREATE INDEX withdrawals_user_created_idx ON withdrawals (user_id, created_at DESC);
CREATE INDEX withdrawals_open_idx ON withdrawals (status, created_at) WHERE status IN ('HELD','APPROVED','SENDING','PENDING','UNKNOWN');

-- Garde : colonnes immuables, transitions de la machine d'état (doc 08 § 18), états finaux figés, ni DELETE ni TRUNCATE.
CREATE FUNCTION withdrawals_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'UPDATE' THEN RAISE EXCEPTION 'withdrawals : % interdit', TG_OP; END IF;
  IF NEW.id <> OLD.id OR NEW.user_id <> OLD.user_id OR NEW.client_key <> OLD.client_key OR NEW.request_hash <> OLD.request_hash
     OR NEW.otp_challenge_id <> OLD.otp_challenge_id OR NEW.beneficiary_phone <> OLD.beneficiary_phone OR NEW.country <> OLD.country
     OR NEW.network <> OLD.network OR NEW.amount <> OLD.amount OR NEW.hold_entry_id <> OLD.hold_entry_id OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'withdrawals : colonne immuable';
  END IF;
  IF OLD.saspay_payout_id IS NOT NULL AND NEW.saspay_payout_id IS DISTINCT FROM OLD.saspay_payout_id THEN
    RAISE EXCEPTION 'withdrawals : identifiant de payout déjà posé';
  END IF;
  IF NEW.status <> OLD.status AND NOT (
        (OLD.status = 'HELD'     AND NEW.status IN ('APPROVED','REJECTED','CANCELLED'))
     OR (OLD.status = 'APPROVED' AND NEW.status IN ('SENDING'))
     OR (OLD.status = 'SENDING'  AND NEW.status IN ('PENDING','FAILED','UNKNOWN','REVIEW'))
     OR (OLD.status = 'UNKNOWN'  AND NEW.status IN ('SENDING','PENDING','FAILED','REVIEW'))
     OR (OLD.status = 'PENDING'  AND NEW.status IN ('PAID','FAILED','REVIEW'))
     OR (OLD.status = 'FAILED'   AND NEW.status = 'REVIEW')) THEN
    RAISE EXCEPTION 'withdrawals : transition % -> % interdite', OLD.status, NEW.status;
  END IF;
  IF NEW.status = OLD.status AND OLD.status IN ('PAID','FAILED','REJECTED','CANCELLED')
     AND (to_jsonb(NEW) - 'updated_at' - 'last_verified_at') IS DISTINCT FROM (to_jsonb(OLD) - 'updated_at' - 'last_verified_at') THEN
    RAISE EXCEPTION 'withdrawals : état final figé (%)', OLD.status;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END $$;
CREATE TRIGGER withdrawals_guard_row         BEFORE UPDATE OR DELETE ON withdrawals FOR EACH ROW       EXECUTE FUNCTION withdrawals_guard();
CREATE TRIGGER withdrawals_guard_no_truncate BEFORE TRUNCATE         ON withdrawals FOR EACH STATEMENT EXECUTE FUNCTION withdrawals_guard();

-- migrate:down
-- Destructeur : réservé au local et aux tests, jamais en production.
DROP TABLE withdrawals;
DROP FUNCTION withdrawals_guard();
DELETE FROM otp_challenges WHERE purpose = 'withdrawal';   -- interdit en production (purge) ; en local seulement
ALTER TABLE otp_challenges
  DROP CONSTRAINT otp_withdrawal_bound, DROP CONSTRAINT otp_intent_len, DROP CONSTRAINT otp_purpose_valid,
  ADD CONSTRAINT otp_purpose_valid CHECK (purpose IN ('auth')),
  DROP COLUMN intent_hash, DROP COLUMN user_id;
```

Notes :
- Le **minimum** et le **maximum** (doc 08 § 16) sont des paramètres de l'application, pas des contraintes SQL ; la base ne garde que la borne technique de 10⁹.
- `reason` n'est jamais montré au joueur (doc 05) ; `anomaly` est interne (alerte).
- Les contraintes `…_complete` assurent qu'un retrait `PAID` a son règlement, et qu'un retrait `FAILED`/`REJECTED`/`CANCELLED` a sa libération : un état final **sans écriture** est impossible.
- Les `REVOKE` du rôle applicatif (aucun `DELETE`) rejoignent ceux du grand livre à la création de l'infrastructure (I-06).

## 2 sexies. Migration `…_games_envol.sql` (L6) — validée

Manches et paris des jeux. Règles métier : **doc 09** (socle) et **10/envol**. Lien avec le grand livre : `ledger_entries.ref_type = 'bet'`, `ref_id = bets.id` (doc 07 § 3). L'`id` d'un pari est obtenu par `SELECT gen_random_uuid()` **dans la transaction de placement**, avant d'écrire la mise (`bet:<id>:stake`).

```sql
-- migrate:up
-- Configuration des jeux (doc 09 § 3) : validée par un schéma Valibot par engine_type à chaque lecture.
ALTER TABLE games ADD COLUMN config jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD CONSTRAINT games_config_object CHECK (jsonb_typeof(config) = 'object');
UPDATE games SET config = '{"minBet":250,"maxBet":500000,"maxPayout":5000000,"rtpBp":9700,"capM100":100000,
  "bettingMs":10000,"endedMs":5000,"rateMicro":70,"minAutoCashoutM100":101}'::jsonb WHERE slug = 'envol';

CREATE TABLE game_rounds (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  game_id          uuid NOT NULL REFERENCES games(id) ON DELETE RESTRICT,
  nonce            bigint NOT NULL,                       -- n° de manche, séquence par jeu (≥ 1)
  status           text NOT NULL DEFAULT 'BETTING',       -- BETTING | RUNNING | ENDED | CANCELLED
  commitment       text NOT NULL,                         -- hex(SHA-256(graine)), publié à l'ouverture
  config           jsonb NOT NULL,                        -- instantané de games.config pour cette manche
  server_seed      text,                                  -- NULL jusqu'à ENDED (hex, 64 car.) ; jamais avant
  result_m100      integer,                               -- NULL jusqu'à ENDED
  betting_ends_at  timestamptz NOT NULL,
  started_at       timestamptz,
  ended_at         timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT game_rounds_nonce_key UNIQUE (game_id, nonce),
  CONSTRAINT game_rounds_nonce_pos CHECK (nonce >= 1),
  CONSTRAINT game_rounds_status_valid CHECK (status IN ('BETTING','RUNNING','ENDED','CANCELLED')),
  CONSTRAINT game_rounds_commitment_fmt CHECK (commitment ~ '^[0-9a-f]{64}$'),
  CONSTRAINT game_rounds_seed_fmt CHECK (server_seed IS NULL OR server_seed ~ '^[0-9a-f]{64}$'),
  CONSTRAINT game_rounds_result_range CHECK (result_m100 IS NULL OR result_m100 >= 100),
  CONSTRAINT game_rounds_started CHECK ((status IN ('RUNNING','ENDED')) = (started_at IS NOT NULL) OR status = 'CANCELLED'),
  CONSTRAINT game_rounds_ended_complete CHECK (
    (status = 'ENDED') = (server_seed IS NOT NULL AND result_m100 IS NOT NULL AND ended_at IS NOT NULL)
    OR status = 'CANCELLED')
);
CREATE INDEX game_rounds_open_idx ON game_rounds (game_id, status) WHERE status IN ('BETTING','RUNNING');
CREATE INDEX game_rounds_ended_idx ON game_rounds (game_id, nonce DESC) WHERE status = 'ENDED';

CREATE TABLE bets (
  id                 uuid PRIMARY KEY,                    -- fourni par l'application (gen_random_uuid() de la transaction)
  user_id            uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  game_id            uuid NOT NULL REFERENCES games(id) ON DELETE RESTRICT,
  round_id           uuid REFERENCES game_rounds(id) ON DELETE RESTRICT,   -- NULL : jeu instantané (L7)
  client_ref         uuid NOT NULL,                       -- idempotence du placement (UUID du client)
  stake              bigint NOT NULL,
  status             text NOT NULL DEFAULT 'PLACED',      -- PLACED | WON | LOST | REFUNDED
  auto_cashout_m100  integer,
  cashed_m100        integer,
  payout             bigint,
  stake_entry_id     uuid NOT NULL REFERENCES ledger_entries(id),   -- (constaté L6) toujours renseignée : un pari n'existe qu'avec sa mise débitée
  final_entry_id     uuid REFERENCES ledger_entries(id),  -- gain ou remboursement
  created_at         timestamptz NOT NULL DEFAULT now(),
  settled_at         timestamptz,
  CONSTRAINT bets_client_ref_key UNIQUE (user_id, client_ref),
  CONSTRAINT bets_stake_pos CHECK (stake > 0),
  CONSTRAINT bets_status_valid CHECK (status IN ('PLACED','WON','LOST','REFUNDED')),
  CONSTRAINT bets_auto_range CHECK (auto_cashout_m100 IS NULL OR auto_cashout_m100 >= 101),
  CONSTRAINT bets_won_complete CHECK ((status = 'WON') = (payout IS NOT NULL AND cashed_m100 IS NOT NULL AND final_entry_id IS NOT NULL AND payout > 0)),
  CONSTRAINT bets_refunded_complete CHECK (status <> 'REFUNDED' OR (final_entry_id IS NOT NULL AND payout IS NULL)),
  CONSTRAINT bets_settled CHECK ((status = 'PLACED') = (settled_at IS NULL))
);
CREATE UNIQUE INDEX bets_one_per_round ON bets (round_id, user_id) WHERE round_id IS NOT NULL;   -- G-6
CREATE INDEX bets_round_idx ON bets (round_id) WHERE status = 'PLACED';
CREATE INDEX bets_user_idx ON bets (user_id, created_at DESC);
-- + triggers game_rounds_guard / bets_guard : transitions autorisées seulement (BETTING→RUNNING→ENDED,
--   BETTING|RUNNING→CANCELLED ; PLACED→WON|LOST|REFUNDED), colonnes immuables (stake, user_id, round_id, commitment,
--   config, nonce), graine et résultat posés une seule fois à ENDED, ni DELETE ni TRUNCATE (même modèle que withdrawals_guard).

-- migrate:down
DROP TABLE bets; DROP TABLE game_rounds; ALTER TABLE games DROP COLUMN config;
```

Notes :
- La **graine** n'est jamais écrite en base avant `ENDED` (elle vit dans le stockage du Durable Object) : un export ou une sauvegarde de la base ne révèle aucune manche en cours.
- `bets.round_id IS NULL` (jeux instantanés) : colonnes de graine client et de `nonce` joueur ajoutées par la migration de L7 (« compléments 04 »).
- Une migration mergée ne se modifie pas (DF-15) : cette section est le brouillon soumis ; la migration sera écrite à l'identique après validation.

## 2 septies. Migration `…_games_instant.sql` (L7) — ✅ validée le 12/12/2026, livrée

Jeux instantanés : paires de graines des joueurs et colonnes de pari. Règles : **doc 09 § 14** et fiches `10-jeux/{pile-ou-face,des-duel,la-roue,chasse-au-tresor}.md`. Aucune nouvelle écriture de grand livre (`bet_stake`, `bet_win`, `bet_refund` suffisent). La **graine serveur n'est jamais en base** avant sa révélation : elle se dérive de `GAME_SEED_KEY` (doc 09 § 14.1) ; seul `commitment` est stocké.

```sql
-- migrate:up
-- Configuration des 4 jeux (doc 09 § 14.4 ; valeurs des fiches). Validée par un schéma Valibot par engine_type à chaque lecture.
UPDATE games SET config = '{"minBet":250,"maxBet":500000,"maxPayout":5000000,"rtpBp":9700,"winM100":194}'::jsonb WHERE slug = 'pile-ou-face';
UPDATE games SET config = '{"minBet":250,"maxBet":500000,"maxPayout":5000000,"rtpBp":9700,"winM100":193,"tieM100":100}'::jsonb WHERE slug = 'des-duel';
UPDATE games SET config = '{"minBet":250,"maxBet":500000,"maxPayout":5000000,"rtpBp":9700,"segments":[1000,50,0,150,0,100,200,0,50,100,0,50,300,0,100,150,100,50,0,200,0,50,0,50,0,500,50,0,150,50,0,200,50,100,0,100,0,300,100,0,100,0,150,0,50,0,50,100,0,100]}'::jsonb WHERE slug = 'la-roue';
UPDATE games SET config = '{"minBet":250,"maxBet":500000,"maxPayout":5000000,"rtpBp":9700,"cells":25,"columns":5,"mineChoices":[1,3,5,10],"defaultMines":3,"openTtlMs":3600000}'::jsonb WHERE slug = 'chasse-au-tresor';

CREATE TABLE game_seeds (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  seed_index     integer NOT NULL,                      -- séquence par joueur (≥ 1) : entre dans la dérivation de la graine
  key_version    smallint NOT NULL DEFAULT 1,           -- version de GAME_SEED_KEY utilisée pour dériver la graine
  commitment     text NOT NULL,                         -- hex(SHA-256(graine)), affiché avant tout pari
  client_seed    text NOT NULL,                         -- modifiable tant que ACTIVE
  next_nonce     bigint NOT NULL DEFAULT 1,             -- jamais remis à 1 ; +1 par pari
  status         text NOT NULL DEFAULT 'ACTIVE',        -- ACTIVE | REVEALED
  revealed_seed  text,                                  -- NULL jusqu'à REVEALED (rotation)
  created_at     timestamptz NOT NULL DEFAULT now(),
  revealed_at    timestamptz,
  rotation_key   uuid,                                  -- clé d'idempotence de la rotation (constaté L7) ; index unique (user_id, rotation_key)
  CONSTRAINT game_seeds_index_key UNIQUE (user_id, seed_index),
  CONSTRAINT game_seeds_index_pos CHECK (seed_index >= 1),
  CONSTRAINT game_seeds_status_valid CHECK (status IN ('ACTIVE','REVEALED')),
  CONSTRAINT game_seeds_commitment_fmt CHECK (commitment ~ '^[0-9a-f]{64}$'),
  CONSTRAINT game_seeds_revealed_fmt CHECK (revealed_seed IS NULL OR revealed_seed ~ '^[0-9a-f]{64}$'),
  CONSTRAINT game_seeds_client_seed_fmt CHECK (client_seed ~ '^[A-Za-z0-9_-]{1,32}$'),
  CONSTRAINT game_seeds_nonce_pos CHECK (next_nonce >= 1),
  CONSTRAINT game_seeds_revealed_complete CHECK ((status = 'REVEALED') = (revealed_seed IS NOT NULL AND revealed_at IS NOT NULL))
);
CREATE UNIQUE INDEX game_seeds_one_active ON game_seeds (user_id) WHERE status = 'ACTIVE';

ALTER TABLE bets
  ADD COLUMN seed_id     uuid REFERENCES game_seeds(id) ON DELETE RESTRICT,   -- NULL : pari d'une manche (Envol)
  ADD COLUMN seed_nonce  bigint,
  ADD COLUMN client_seed text,                           -- graine client EN VIGUEUR au pari (la paire peut en changer ensuite)
  ADD COLUMN params      jsonb,                          -- paramètres du pari (immuables) : {"side":"pile"}, {"mines":3}, {}
  ADD COLUMN result      jsonb,                          -- résultat ; mines : cases révélées tant que ouvert (modifiable)
  ADD COLUMN config      jsonb,                          -- instantané de games.config au pari
  ADD COLUMN touched_at  timestamptz NOT NULL DEFAULT now(),   -- dernière action (TTL des parties mines ouvertes)
  ADD CONSTRAINT bets_instant_complete CHECK (
    (seed_id IS NOT NULL) = (round_id IS NULL)
    AND (seed_id IS NULL) = (seed_nonce IS NULL)
    AND (seed_id IS NULL) = (client_seed IS NULL)
    AND (seed_id IS NULL) = (params IS NULL)
    AND (seed_id IS NULL) = (config IS NULL)
    AND (seed_nonce IS NULL OR seed_nonce >= 1)),
  ADD CONSTRAINT bets_client_seed_fmt CHECK (client_seed IS NULL OR client_seed ~ '^[A-Za-z0-9_-]{1,32}$');
CREATE UNIQUE INDEX bets_seed_nonce_key ON bets (seed_id, seed_nonce) WHERE seed_id IS NOT NULL;     -- un nonce ne sert qu'une fois
CREATE UNIQUE INDEX bets_one_open_instant ON bets (user_id, game_id) WHERE status = 'PLACED' AND round_id IS NULL;  -- une partie ouverte
CREATE INDEX bets_open_touched_idx ON bets (touched_at) WHERE status = 'PLACED' AND round_id IS NULL;               -- cron des parties abandonnées
CREATE INDEX bets_user_game_idx ON bets (user_id, game_id, created_at DESC);

-- game_seeds_guard : user_id, seed_index, key_version, commitment, created_at immuables ; client_seed modifiable seulement
--   tant que ACTIVE ; next_nonce ne fait que croître ; ACTIVE → REVEALED une seule fois (revealed_seed et revealed_at posés
--   ensemble) ; REVEALED figé ; ni DELETE ni TRUNCATE (même modèle que withdrawals_guard).
-- bets_guard (CREATE OR REPLACE) : ajoute seed_id, seed_nonce, client_seed, params, config aux colonnes immuables ;
--   `result` et `touched_at` ne changent que tant que PLACED (touched_at ne recule jamais) ; le reste de L6 est inchangé.

-- migrate:down
-- Destructeur : réservé au local et aux tests. Restaure bets_guard de L6, supprime game_seeds et les colonnes ajoutées.
```

Notes :
- Un pari instantané traverse `PLACED` **dans la transaction de placement** (insert puis `settleBet`) ; seuls les paris `mines` restent `PLACED` entre deux requêtes (`bets_one_open_instant`).
- `bets.result` d'un pari terminé contient la **disposition complète** (mines), les dés, le segment ou le côté (doc 10) ; il ne contient **jamais** la graine serveur.
- Une migration mergée ne se modifie pas (DF-15) : cette section est le brouillon soumis ; la migration sera écrite à l'identique après validation.

## 3. Règles d'usage (applicatives)

- **Création d'un compte** (doc 06 § 3) : `INSERT INTO users … ON CONFLICT (phone_e164) DO NOTHING`, puis `SELECT`. `users` et `auth_identities` sont créés dans la **même transaction** que la session et l'audit.
- **Transitions de `otp_challenges.status`** : `PENDING → VERIFIED | LOCKED | EXPIRED | SUPERSEDED`. Aucune autre transition, aucun retour à `PENDING`.
- **Transitions de `users.status`** : `PENDING_PROFILE → ACTIVE` (saisie du nom) ; `ACTIVE ↔ SUSPENDED` (back-office, L8).
- **Événements d'audit L1** : `auth.otp_started`, `auth.otp_verified`, `auth.otp_failed`, `auth.otp_locked`, `auth.login`, `auth.logout`, `user.created`, `user.profile_completed`, et `auth.login_refused` (compte suspendu, ajouté en L1). `auth.otp_failed`/`auth.otp_locked` ne sont écrits que pour un code faux sur un défi existant et actif. `metadata` ne contient que : `country`, `phoneMasked`, `challengeId`, `attemptsLeft`. Le téléphone n'y figure **jamais** en clair.
- **Purge** (cron horaire `0 * * * *`, doc 14 § 3) : `DELETE FROM otp_challenges WHERE created_at < now() - interval '24 hours'` ; `DELETE FROM sessions WHERE absolute_expires_at < now() - interval '7 days' OR revoked_at < now() - interval '7 days'`. `audit_log` n'est jamais purgé automatiquement (durée de conservation à fixer avec le juridique, hors périmètre).
- **Grand livre (L3)** : on n'écrit dans `ledger_*` que par `postEntry()` (doc 07 § 4) ; aucun `UPDATE` de `balance`, aucune suppression, aucune correction directe : une erreur se corrige par une écriture d'ajustement. Les comptes d'un utilisateur naissent avec lui (trigger `users_ledger_accounts`). Les montants sont des `bigint` lus avec `parseBigint` (doc 02 § 4).
- **Dépôts (L4)** : un dépôt ne change d'état que par `settleDeposit()` (doc 08 § 7) ou, à sa création, par le service de dépôt ; toujours `SELECT … FOR UPDATE` puis relecture de l'état, dans la même transaction que l'écriture du grand livre. **Événements d'audit L4** : `deposit.created`, `deposit.credited`, `deposit.failed`, `deposit.expired`, `deposit.review` (métadonnées : `depositId`, `network`, `amount` ; **jamais** de numéro ni d'OTP).
- **Purge (L4)** : cron horaire, `DELETE FROM webhook_events WHERE received_at < now() - interval '90 days'`. Les dépôts ne se purgent jamais.
- **Délais progressifs** : `n` (numéro, 24 h) et `m` (IP, 1 h) se lisent par comptage sur `otp_challenges` (index ci-dessus) ; la purge à 24 h couvre ces fenêtres. Les statistiques par pays se lisent dans les logs `otp.volume`, pas par un index dédié.

## 4. Critères d'acceptation (→ tests de migration et d'intégration)

1. **Étant donné** une base vierge, **quand** `up`, `rollback`, `up`, **alors** aucun échec et le schéma final est identique (CI).
2. **Étant donné** deux `INSERT` de `users` avec le même `phone_e164`, **alors** le second est refusé (unicité).
3. **Étant donné** `status='ACTIVE'` sans prénom ou nom, **alors** refusé par `users_active_has_name`.
4. **Étant donné** deux défis `PENDING` pour le même numéro et le même usage, **alors** le second est refusé ; un défi `SUPERSEDED` ne bloque pas.
5. **Étant donné** `attempts = 6` avec `max_attempts = 5`, **alors** refusé.
6. **Étant donné** un `UPDATE`, `DELETE` ou `TRUNCATE` sur `audit_log`, **alors** exception (y compris avec le rôle propriétaire).
7. **Étant donné** un `token_hash` de longueur ≠ 32, ou un doublon, **alors** refusé.
8. **Étant donné** un numéro non conforme (`06 12…`, sans `+`), **alors** `users_phone_format` le refuse.

9. *(L2)* **Étant donné** `up`, `rollback`, `up`, **alors** la table `games` est recréée avec exactement 5 lignes, toutes `coming_soon`, dans l'ordre `envol, des-duel, la-roue, pile-ou-face, chasse-au-tresor`.
10. *(L2)* **Étant donné** un `slug` en majuscules, avec espace, trop court ou en double, **alors** refusé. Un `status` hors liste est refusé ; un `thumbnail_path` externe (`https://…`, `//…`) ou contenant `..` est refusé.
11. *(L2)* **Étant donné** un `engine_type` inconnu mais bien formé (`'bingo'`), **alors** accepté (la tolérance est voulue).

12. *(L3)* **Étant donné** `up`, `rollback`, `up`, **alors** les tables `ledger_*` sont recréées vides, avec 4 comptes système (`house`, `psp_clearing`, `psp_fees`, `adjustment`) et 2 comptes (`user_cash`, `user_withdraw_hold`, solde 0) par utilisateur déjà présent.
13. *(L3)* **Étant donné** l'`INSERT` d'un utilisateur, **alors** ses 2 comptes existent dans la même transaction ; un second compte du même type pour lui, un compte système en double, un compte joueur sans `user_id` ou un compte système avec `user_id` sont refusés.
14. *(L3)* **Étant donné** des lignes de somme ≠ 0, une écriture à une seule ligne ou une écriture sans ligne, **quand** `COMMIT`, **alors** la transaction échoue ; une écriture équilibrée à 2 lignes passe.
15. *(L3)* **Étant donné** un `UPDATE`, `DELETE` ou `TRUNCATE` sur `ledger_entries` ou `ledger_postings`, **alors** exception (y compris avec le rôle propriétaire).
16. *(L3)* **Étant donné** un `UPDATE` direct de `ledger_accounts.balance` ou `version`, un changement de `kind`/`user_id`, un `DELETE` ou un `TRUNCATE`, **alors** exception.
17. *(L3)* **Étant donné** une ligne qui rendrait `user_cash` négatif, **alors** refusée (`23514`, `ledger_accounts_nonneg`) et rien n'est enregistré ; la même ligne sur `house` ou `psp_clearing` est acceptée.
18. *(L3)* **Étant donné** trois lignes successives sur un compte, **alors** `account_seq` vaut 1, 2, 3, `balance_after` suit le solde et `version` = 3.
19. *(L3)* **Étant donné** une `idempotency_key` en double ou mal formée, un ajustement sans `note`, un `kind` inconnu, **alors** refusé.
20. *(L3)* **Étant donné** un montant de 0 ou de valeur absolue > 10¹², **alors** refusé.

21. *(L4)* **Étant donné** `up`, `rollback`, `up`, **alors** `deposits` et `webhook_events` sont recréées vides.
22. *(L4)* **Étant donné** un dépôt `PENDING` sans `expires_at`, ou sans identifiant SasPay (ni session), **alors** refusé ; un dépôt `CREDITED` sans écriture, sans `credited_at`, `debited_amount` ou `fee_amount` (ou l'inverse : une écriture sur un dépôt non `CREDITED`), **alors** refusé ; `FAILED`/`REVIEW` sans `reason` (ou `reason` sur un autre état), **alors** refusé.
23. *(L4)* **Étant donné** un `UPDATE` de `amount`, `user_id`, `network`, `method`, `client_key`, `payer_phone` ou `request_hash`, ou le changement d'un identifiant SasPay déjà posé, **alors** exception ; un `DELETE` ou `TRUNCATE`, **alors** exception (y compris avec le rôle propriétaire).
24. *(L4)* **Étant donné** les transitions du doc 08 § 4, **alors** seules celles-ci sont acceptées (`INITIATING → PENDING|FAILED`, `PENDING → CREDITED|FAILED|EXPIRED|REVIEW`, `EXPIRED → CREDITED|REVIEW`, `FAILED → REVIEW`) ; toute autre (`PENDING → INITIATING`, `CREDITED → *`, `FAILED → CREDITED`…) lève une exception.
25. *(L4)* **Étant donné** un dépôt `CREDITED`, `FAILED` ou `REVIEW`, **alors** seuls `last_verified_at` et `updated_at` peuvent encore changer.
26. *(L4)* **Étant donné** deux dépôts du même joueur avec la même `client_key`, ou deux dépôts avec le même `saspay_payment_id`, **alors** le second est refusé ; la même `client_key` pour deux joueurs est acceptée.
27. *(L4)* **Étant donné** un `network` en majuscules ou mal formé, un montant ≤ 0 ou > 10⁹, un `payer_phone` non E.164, un `method='softpay'` sans réseau ou un `method='checkout'` avec réseau, **alors** refusé.
28. *(L4)* **Étant donné** deux `INSERT` de `webhook_events` avec la même `dedupe_key`, **alors** le second est refusé ; un `event` hors `transaction.*` ou un `outcome` inconnu est refusé.

29. *(L6)* **Étant donné** `up`, `rollback`, `up`, **alors** `bets` et `game_rounds` sont recréées vides et `games.config` d'Envol vaut la configuration du doc 10/envol § 10.
30. *(L6)* **Étant donné** un `UPDATE` de `stake`, `user_id`, `round_id`, `commitment`, `nonce`, un `DELETE` ou un `TRUNCATE`, **alors** exception ; une manche `ENDED` ou `CANCELLED` et un pari `WON`/`LOST`/`REFUNDED` ne changent plus.
31. *(L6)* **Étant donné** les transitions du doc 09 § 5, **alors** seules celles-ci sont acceptées ; une manche `ENDED` sans graine ou sans résultat, un pari `WON` sans paiement ni écriture, ou une graine mal formée sont refusés.
32. *(L6)* **Étant donné** deux paris d'un même joueur dans la même manche, ou la même `client_ref` pour un même joueur, **alors** le second est refusé ; une même `client_ref` pour deux joueurs est acceptée.

33. *(L7)* **Étant donné** `up`, `rollback`, `up`, **alors** `game_seeds` est recréée vide, les colonnes de `bets` disparaissent puis reviennent, et la config des 4 jeux vaut celle des fiches.
34. *(L7)* **Étant donné** deux paires `ACTIVE` pour un même joueur, un `seed_index` en double, une graine client hors `^[A-Za-z0-9_-]{1,32}$`, un `next_nonce` < 1, ou un `REVEALED` sans graine révélée, **alors** refusé ; un `UPDATE` de `commitment`, `seed_index` ou `user_id`, un recul de `next_nonce`, une modification d'une paire `REVEALED`, un `DELETE` ou `TRUNCATE`, **alors** exception (y compris avec le rôle propriétaire).
35. *(L7)* **Étant donné** deux paris avec le même `(seed_id, seed_nonce)`, **alors** le second est refusé ; deux paris `PLACED` d'un même joueur pour un même jeu instantané, **alors** le second est refusé ; un pari avec `seed_id` et `round_id` à la fois, ou sans l'un ni l'autre, ou avec `seed_id` sans `params`/`config`/`client_seed`, **alors** refusé.
36. *(L7)* **Étant donné** un `UPDATE` de `seed_id`, `seed_nonce`, `client_seed`, `params` ou `config` d'un pari, ou de `result` d'un pari non `PLACED`, **alors** exception ; `result` et `touched_at` d'un pari `PLACED` se modifient, `touched_at` ne recule pas.
37. *(L7)* **Étant donné** les paris d'Envol existants (L6) avant et après la migration, **alors** ils sont inchangés (`seed_id` et colonnes d'instantané `NULL`) et tous les tests de L6 passent.

## 5. Interdits

- Ne jamais stocker un code OTP, un jeton de session, une IP ni un numéro de téléphone dans `audit_log.metadata` en clair.
- Ne jamais modifier une migration déjà mergée ; ne jamais `sql.unsafe` hors migrations ; ne jamais `UPDATE` ou `DELETE` l'audit.
- Ne jamais dupliquer la liste des pays dans une contrainte SQL.
- Ne jamais écrire dans `ledger_*` hors `postEntry()`, ni désactiver un trigger du grand livre, ni corriger un solde par `UPDATE`.
- Ne jamais supprimer un utilisateur (`ON DELETE RESTRICT`) : la suppression de compte relève d'une procédure juridique (hors périmètre).
- *(L4)* Ne jamais supprimer ni modifier directement un dépôt (états finaux figés) ; ne jamais stocker le corps d'un webhook, un OTP de paiement ni un numéro de téléphone dans `deposits`, `webhook_events` ou leurs métadonnées d'audit.
- *(L7)* Ne jamais stocker une graine serveur dans `game_seeds` avant sa révélation ni dans `bets.result`/`config` ; ne jamais remettre `next_nonce` à 1 ni réutiliser un `(seed_id, seed_nonce)` ; ne jamais renvoyer `seed_id`, `key_version` ni `config` d'un pari à un autre joueur.
