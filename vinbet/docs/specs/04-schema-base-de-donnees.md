# 04 — Schéma de base de données

> **Statut :** ✅ **validé par le porteur du projet le 6/12/2026** (délais OTP progressifs, 50/50 des thèmes) · **Périmètre actuel : tables des lots L1** (auth, audit) **et L2** (`games`, § 2 bis — *complément L2 en attente de validation*). Les tables des autres lots (`games` L2, `ledger_*` L3, `deposits` L4, `withdrawals` L5, `game_rounds`/`bets` L6, `webhook_events` L4) **s'ajoutent à ce document au début de leur lot** (« compléments 04 », doc 17).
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

## 3. Règles d'usage (applicatives)

- **Création d'un compte** (doc 06 § 3) : `INSERT INTO users … ON CONFLICT (phone_e164) DO NOTHING`, puis `SELECT`. `users` et `auth_identities` sont créés dans la **même transaction** que la session et l'audit.
- **Transitions de `otp_challenges.status`** : `PENDING → VERIFIED | LOCKED | EXPIRED | SUPERSEDED`. Aucune autre transition, aucun retour à `PENDING`.
- **Transitions de `users.status`** : `PENDING_PROFILE → ACTIVE` (saisie du nom) ; `ACTIVE ↔ SUSPENDED` (back-office, L8).
- **Événements d'audit L1** : `auth.otp_started`, `auth.otp_verified`, `auth.otp_failed`, `auth.otp_locked`, `auth.login`, `auth.logout`, `user.created`, `user.profile_completed`, et `auth.login_refused` (compte suspendu, ajouté en L1). `auth.otp_failed`/`auth.otp_locked` ne sont écrits que pour un code faux sur un défi existant et actif. `metadata` ne contient que : `country`, `phoneMasked`, `challengeId`, `attemptsLeft`. Le téléphone n'y figure **jamais** en clair.
- **Purge** (cron horaire `0 * * * *`, doc 14 § 3) : `DELETE FROM otp_challenges WHERE created_at < now() - interval '24 hours'` ; `DELETE FROM sessions WHERE absolute_expires_at < now() - interval '7 days' OR revoked_at < now() - interval '7 days'`. `audit_log` n'est jamais purgé automatiquement (durée de conservation à fixer avec le juridique, hors périmètre).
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

## 5. Interdits

- Ne jamais stocker un code OTP, un jeton de session, une IP ni un numéro de téléphone dans `audit_log.metadata` en clair.
- Ne jamais modifier une migration déjà mergée ; ne jamais `sql.unsafe` hors migrations ; ne jamais `UPDATE` ou `DELETE` l'audit.
- Ne jamais dupliquer la liste des pays dans une contrainte SQL.
- Ne jamais supprimer un utilisateur (`ON DELETE RESTRICT`) : la suppression de compte relève d'une procédure juridique (hors périmètre).
