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
