# 04 — Schéma de base de données

> **Statut :** ✅ **validé par le porteur du projet le 6/12/2026** (délais OTP progressifs, 50/50 des thèmes) · **Périmètre actuel : tables des lots L1** (auth, audit) **et L2** (`games`, § 2 bis — *validé le 6/12/2026*), **plus `ledger_*` de L3 (§ 2 ter — ⏳ en attente de validation)**. Les tables des autres lots (`deposits` L4, `withdrawals` L5, `game_rounds`/`bets` L6, `webhook_events` L4) **s'ajoutent à ce document au début de leur lot** (« compléments 04 », doc 17).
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

## 2 ter. Migration `20261206150000_ledger.sql` (L3) — ⏳ en attente de validation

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

## 3. Règles d'usage (applicatives)

- **Création d'un compte** (doc 06 § 3) : `INSERT INTO users … ON CONFLICT (phone_e164) DO NOTHING`, puis `SELECT`. `users` et `auth_identities` sont créés dans la **même transaction** que la session et l'audit.
- **Transitions de `otp_challenges.status`** : `PENDING → VERIFIED | LOCKED | EXPIRED | SUPERSEDED`. Aucune autre transition, aucun retour à `PENDING`.
- **Transitions de `users.status`** : `PENDING_PROFILE → ACTIVE` (saisie du nom) ; `ACTIVE ↔ SUSPENDED` (back-office, L8).
- **Événements d'audit L1** : `auth.otp_started`, `auth.otp_verified`, `auth.otp_failed`, `auth.otp_locked`, `auth.login`, `auth.logout`, `user.created`, `user.profile_completed`, et `auth.login_refused` (compte suspendu, ajouté en L1). `auth.otp_failed`/`auth.otp_locked` ne sont écrits que pour un code faux sur un défi existant et actif. `metadata` ne contient que : `country`, `phoneMasked`, `challengeId`, `attemptsLeft`. Le téléphone n'y figure **jamais** en clair.
- **Purge** (cron horaire `0 * * * *`, doc 14 § 3) : `DELETE FROM otp_challenges WHERE created_at < now() - interval '24 hours'` ; `DELETE FROM sessions WHERE absolute_expires_at < now() - interval '7 days' OR revoked_at < now() - interval '7 days'`. `audit_log` n'est jamais purgé automatiquement (durée de conservation à fixer avec le juridique, hors périmètre).
- **Grand livre (L3)** : on n'écrit dans `ledger_*` que par `postEntry()` (doc 07 § 4) ; aucun `UPDATE` de `balance`, aucune suppression, aucune correction directe : une erreur se corrige par une écriture d'ajustement. Les comptes d'un utilisateur naissent avec lui (trigger `users_ledger_accounts`). Les montants sont des `bigint` lus avec `parseBigint` (doc 02 § 4).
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

## 5. Interdits

- Ne jamais stocker un code OTP, un jeton de session, une IP ni un numéro de téléphone dans `audit_log.metadata` en clair.
- Ne jamais modifier une migration déjà mergée ; ne jamais `sql.unsafe` hors migrations ; ne jamais `UPDATE` ou `DELETE` l'audit.
- Ne jamais dupliquer la liste des pays dans une contrainte SQL.
- Ne jamais écrire dans `ledger_*` hors `postEntry()`, ni désactiver un trigger du grand livre, ni corriger un solde par `UPDATE`.
- Ne jamais supprimer un utilisateur (`ON DELETE RESTRICT`) : la suppression de compte relève d'une procédure juridique (hors périmètre).
