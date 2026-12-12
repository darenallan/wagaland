-- migrate:up

-- Jeux instantanés (L7, doc 04 § 2 septies ; règles : doc 09 § 14 et fiches 10-jeux/*.md).
-- La graine serveur n'est JAMAIS en base avant sa révélation (dérivée de GAME_SEED_KEY) : seul `commitment` est stocké.

-- Configuration des 4 jeux (validée par un schéma Valibot par engine_type à chaque lecture, RTP exact contrôlé).
UPDATE games SET config = '{"minBet":250,"maxBet":500000,"maxPayout":5000000,"rtpBp":9700,"winM100":194}'::jsonb
 WHERE slug = 'pile-ou-face';
UPDATE games SET config = '{"minBet":250,"maxBet":500000,"maxPayout":5000000,"rtpBp":9700,"winM100":193,"tieM100":100}'::jsonb
 WHERE slug = 'des-duel';
UPDATE games SET config = '{"minBet":250,"maxBet":500000,"maxPayout":5000000,"rtpBp":9700,"segments":[1000,50,0,150,0,100,200,0,50,100,0,50,300,0,100,150,100,50,0,200,0,50,0,50,0,500,50,0,150,50,0,200,50,100,0,100,0,300,100,0,100,0,150,0,50,0,50,100,0,100]}'::jsonb
 WHERE slug = 'la-roue';
UPDATE games SET config = '{"minBet":250,"maxBet":500000,"maxPayout":5000000,"rtpBp":9700,"cells":25,"columns":5,"mineChoices":[1,3,5,10],"defaultMines":3,"openTtlMs":3600000}'::jsonb
 WHERE slug = 'chasse-au-tresor';

CREATE TABLE game_seeds (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  seed_index     integer NOT NULL,
  key_version    smallint NOT NULL DEFAULT 1,
  commitment     text NOT NULL,
  client_seed    text NOT NULL,
  next_nonce     bigint NOT NULL DEFAULT 1,
  status         text NOT NULL DEFAULT 'ACTIVE',
  revealed_seed  text,
  created_at     timestamptz NOT NULL DEFAULT now(),
  revealed_at    timestamptz,
  rotation_key   uuid,
  CONSTRAINT game_seeds_index_key UNIQUE (user_id, seed_index),
  CONSTRAINT game_seeds_index_pos CHECK (seed_index >= 1),
  CONSTRAINT game_seeds_status_valid CHECK (status IN ('ACTIVE','REVEALED')),
  CONSTRAINT game_seeds_commitment_fmt CHECK (commitment ~ '^[0-9a-f]{64}$'),
  CONSTRAINT game_seeds_revealed_fmt CHECK (revealed_seed IS NULL OR revealed_seed ~ '^[0-9a-f]{64}$'),
  CONSTRAINT game_seeds_client_seed_fmt CHECK (client_seed ~ '^[A-Za-z0-9_-]{1,32}$'),
  CONSTRAINT game_seeds_nonce_pos CHECK (next_nonce >= 1),
  CONSTRAINT game_seeds_revealed_complete CHECK (
    (status = 'REVEALED') = (revealed_seed IS NOT NULL AND revealed_at IS NOT NULL)
  )
);
CREATE UNIQUE INDEX game_seeds_one_active ON game_seeds (user_id) WHERE status = 'ACTIVE';
-- `Idempotency-Key` de la rotation qui a révélé la paire : un rejeu renvoie la même réponse sans nouvelle rotation.
CREATE UNIQUE INDEX game_seeds_rotation_key ON game_seeds (user_id, rotation_key) WHERE rotation_key IS NOT NULL;

-- Paire de graines : identité et engagement immuables, nonce qui ne recule jamais, ACTIVE → REVEALED une seule fois,
-- paire révélée figée, ni DELETE ni TRUNCATE.
CREATE FUNCTION game_seeds_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'UPDATE' THEN RAISE EXCEPTION 'game_seeds : % interdit', TG_OP; END IF;
  IF NEW.id <> OLD.id OR NEW.user_id <> OLD.user_id OR NEW.seed_index <> OLD.seed_index
     OR NEW.key_version <> OLD.key_version OR NEW.commitment <> OLD.commitment OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'game_seeds : colonne immuable';
  END IF;
  IF OLD.status = 'REVEALED' THEN
    RAISE EXCEPTION 'game_seeds : paire révélée figée';
  END IF;
  IF NEW.rotation_key IS NOT NULL AND NEW.status <> 'REVEALED' THEN
    RAISE EXCEPTION 'game_seeds : rotation_key réservée à la révélation';
  END IF;
  IF NEW.next_nonce < OLD.next_nonce THEN
    RAISE EXCEPTION 'game_seeds : le nonce ne recule jamais';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER game_seeds_guard_row         BEFORE UPDATE OR DELETE ON game_seeds FOR EACH ROW       EXECUTE FUNCTION game_seeds_guard();
CREATE TRIGGER game_seeds_guard_no_truncate BEFORE TRUNCATE         ON game_seeds FOR EACH STATEMENT EXECUTE FUNCTION game_seeds_guard();

ALTER TABLE bets
  ADD COLUMN seed_id     uuid REFERENCES game_seeds(id) ON DELETE RESTRICT,
  ADD COLUMN seed_nonce  bigint,
  ADD COLUMN client_seed text,
  ADD COLUMN params      jsonb,
  ADD COLUMN result      jsonb,
  ADD COLUMN config      jsonb,
  ADD COLUMN touched_at  timestamptz NOT NULL DEFAULT now(),
  ADD CONSTRAINT bets_instant_complete CHECK (
    (seed_id IS NOT NULL) = (round_id IS NULL)
    AND (seed_id IS NULL) = (seed_nonce IS NULL)
    AND (seed_id IS NULL) = (client_seed IS NULL)
    AND (seed_id IS NULL) = (params IS NULL)
    AND (seed_id IS NULL) = (config IS NULL)
    AND (seed_nonce IS NULL OR seed_nonce >= 1)
  ),
  ADD CONSTRAINT bets_client_seed_fmt CHECK (client_seed IS NULL OR client_seed ~ '^[A-Za-z0-9_-]{1,32}$');
CREATE UNIQUE INDEX bets_seed_nonce_key ON bets (seed_id, seed_nonce) WHERE seed_id IS NOT NULL;
CREATE UNIQUE INDEX bets_one_open_instant ON bets (user_id, game_id) WHERE status = 'PLACED' AND round_id IS NULL;
CREATE INDEX bets_open_touched_idx ON bets (touched_at) WHERE status = 'PLACED' AND round_id IS NULL;
CREATE INDEX bets_user_game_idx ON bets (user_id, game_id, created_at DESC);

-- bets_guard (remplace celui de L6) : les colonnes de graine, de paramètres et de config sont immuables ;
-- `result` et `touched_at` ne changent que tant que le pari est PLACED (la garde d'état final couvre le reste).
CREATE OR REPLACE FUNCTION bets_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'UPDATE' THEN RAISE EXCEPTION 'bets : % interdit', TG_OP; END IF;
  IF NEW.id <> OLD.id OR NEW.user_id <> OLD.user_id OR NEW.game_id <> OLD.game_id
     OR NEW.round_id IS DISTINCT FROM OLD.round_id OR NEW.client_ref <> OLD.client_ref OR NEW.stake <> OLD.stake
     OR NEW.auto_cashout_m100 IS DISTINCT FROM OLD.auto_cashout_m100 OR NEW.stake_entry_id <> OLD.stake_entry_id
     OR NEW.created_at <> OLD.created_at
     OR NEW.seed_id IS DISTINCT FROM OLD.seed_id OR NEW.seed_nonce IS DISTINCT FROM OLD.seed_nonce
     OR NEW.client_seed IS DISTINCT FROM OLD.client_seed OR NEW.params IS DISTINCT FROM OLD.params
     OR NEW.config IS DISTINCT FROM OLD.config THEN
    RAISE EXCEPTION 'bets : colonne immuable';
  END IF;
  IF OLD.status <> 'PLACED' THEN
    RAISE EXCEPTION 'bets : état final figé (%)', OLD.status;
  END IF;
  IF NEW.status <> 'PLACED' AND NEW.status NOT IN ('WON','LOST','REFUNDED') THEN
    RAISE EXCEPTION 'bets : transition % -> % interdite', OLD.status, NEW.status;
  END IF;
  IF NEW.touched_at < OLD.touched_at THEN
    RAISE EXCEPTION 'bets : touched_at ne recule pas';
  END IF;
  RETURN NEW;
END $$;

-- migrate:down
-- Destructeur : réservé au local et aux tests, jamais en production.
CREATE OR REPLACE FUNCTION bets_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'UPDATE' THEN RAISE EXCEPTION 'bets : % interdit', TG_OP; END IF;
  IF NEW.id <> OLD.id OR NEW.user_id <> OLD.user_id OR NEW.game_id <> OLD.game_id
     OR NEW.round_id IS DISTINCT FROM OLD.round_id OR NEW.client_ref <> OLD.client_ref OR NEW.stake <> OLD.stake
     OR NEW.auto_cashout_m100 IS DISTINCT FROM OLD.auto_cashout_m100 OR NEW.stake_entry_id <> OLD.stake_entry_id
     OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'bets : colonne immuable';
  END IF;
  IF OLD.status <> 'PLACED' THEN
    RAISE EXCEPTION 'bets : état final figé (%)', OLD.status;
  END IF;
  IF NEW.status <> 'PLACED' AND NEW.status NOT IN ('WON','LOST','REFUNDED') THEN
    RAISE EXCEPTION 'bets : transition % -> % interdite', OLD.status, NEW.status;
  END IF;
  RETURN NEW;
END $$;

DROP INDEX bets_user_game_idx;
DROP INDEX bets_open_touched_idx;
DROP INDEX bets_one_open_instant;
DROP INDEX bets_seed_nonce_key;
ALTER TABLE bets
  DROP CONSTRAINT bets_client_seed_fmt,
  DROP CONSTRAINT bets_instant_complete,
  DROP COLUMN touched_at,
  DROP COLUMN config,
  DROP COLUMN result,
  DROP COLUMN params,
  DROP COLUMN client_seed,
  DROP COLUMN seed_nonce,
  DROP COLUMN seed_id;
DROP TABLE game_seeds;
DROP FUNCTION game_seeds_guard();
UPDATE games SET config = '{}'::jsonb WHERE slug IN ('pile-ou-face', 'des-duel', 'la-roue', 'chasse-au-tresor');
