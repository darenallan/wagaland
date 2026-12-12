-- migrate:up

-- Manches et paris des jeux (L6, doc 04 § 2 sexies ; règles : doc 09 et 10/envol).
-- Lien avec le grand livre : ledger_entries.ref_type = 'bet', ref_id = bets.id (doc 07 § 3).

-- Configuration des jeux : validée par un schéma Valibot par engine_type à chaque lecture.
ALTER TABLE games
  ADD COLUMN config jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD CONSTRAINT games_config_object CHECK (jsonb_typeof(config) = 'object');

UPDATE games SET config = '{"minBet":250,"maxBet":500000,"maxPayout":5000000,"rtpBp":9700,"capM100":100000,"bettingMs":10000,"endedMs":5000,"rateMicro":70,"minAutoCashoutM100":101}'::jsonb
 WHERE slug = 'envol';

CREATE TABLE game_rounds (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  game_id          uuid NOT NULL REFERENCES games(id) ON DELETE RESTRICT,
  nonce            bigint NOT NULL,
  status           text NOT NULL DEFAULT 'BETTING',
  commitment       text NOT NULL,
  config           jsonb NOT NULL,
  server_seed      text,
  result_m100      integer,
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
  CONSTRAINT game_rounds_started CHECK (status = 'CANCELLED' OR ((status IN ('RUNNING','ENDED')) = (started_at IS NOT NULL))),
  CONSTRAINT game_rounds_ended_complete CHECK (
    status = 'CANCELLED'
    OR ((status = 'ENDED') = (server_seed IS NOT NULL AND result_m100 IS NOT NULL AND ended_at IS NOT NULL))
  ),
  CONSTRAINT game_rounds_cancelled_clean CHECK (status <> 'CANCELLED' OR (server_seed IS NULL AND result_m100 IS NULL))
);
CREATE INDEX game_rounds_open_idx ON game_rounds (game_id, status) WHERE status IN ('BETTING','RUNNING');
CREATE INDEX game_rounds_ended_idx ON game_rounds (game_id, nonce DESC) WHERE status = 'ENDED';

CREATE TABLE bets (
  id                 uuid PRIMARY KEY,
  user_id            uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  game_id            uuid NOT NULL REFERENCES games(id) ON DELETE RESTRICT,
  round_id           uuid REFERENCES game_rounds(id) ON DELETE RESTRICT,
  client_ref         uuid NOT NULL,
  stake              bigint NOT NULL,
  status             text NOT NULL DEFAULT 'PLACED',
  auto_cashout_m100  integer,
  cashed_m100        integer,
  payout             bigint,
  stake_entry_id     uuid NOT NULL REFERENCES ledger_entries(id),
  final_entry_id     uuid REFERENCES ledger_entries(id),
  created_at         timestamptz NOT NULL DEFAULT now(),
  settled_at         timestamptz,
  CONSTRAINT bets_client_ref_key UNIQUE (user_id, client_ref),
  CONSTRAINT bets_stake_pos CHECK (stake > 0),
  CONSTRAINT bets_status_valid CHECK (status IN ('PLACED','WON','LOST','REFUNDED')),
  CONSTRAINT bets_auto_range CHECK (auto_cashout_m100 IS NULL OR auto_cashout_m100 >= 101),
  CONSTRAINT bets_won_complete CHECK (
    (status = 'WON') = (payout IS NOT NULL AND cashed_m100 IS NOT NULL AND final_entry_id IS NOT NULL AND payout > 0)
  ),
  CONSTRAINT bets_refunded_complete CHECK (status <> 'REFUNDED' OR (final_entry_id IS NOT NULL AND payout IS NULL)),
  CONSTRAINT bets_lost_clean CHECK (status <> 'LOST' OR (final_entry_id IS NULL AND payout IS NULL)),
  CONSTRAINT bets_settled CHECK ((status = 'PLACED') = (settled_at IS NULL))
);
CREATE UNIQUE INDEX bets_one_per_round ON bets (round_id, user_id) WHERE round_id IS NOT NULL;
CREATE INDEX bets_round_idx ON bets (round_id) WHERE status = 'PLACED';
CREATE INDEX bets_user_idx ON bets (user_id, created_at DESC);

-- Les manches : transitions BETTING→RUNNING→ENDED, BETTING|RUNNING→CANCELLED ; la graine et le résultat ne se
-- posent qu'à ENDED (jamais avant) ; états finaux figés ; ni DELETE ni TRUNCATE.
CREATE FUNCTION game_rounds_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'UPDATE' THEN RAISE EXCEPTION 'game_rounds : % interdit', TG_OP; END IF;
  IF NEW.id <> OLD.id OR NEW.game_id <> OLD.game_id OR NEW.nonce <> OLD.nonce OR NEW.commitment <> OLD.commitment
     OR NEW.config <> OLD.config OR NEW.betting_ends_at <> OLD.betting_ends_at OR NEW.created_at <> OLD.created_at THEN
    RAISE EXCEPTION 'game_rounds : colonne immuable';
  END IF;
  IF OLD.status IN ('ENDED','CANCELLED') THEN
    RAISE EXCEPTION 'game_rounds : état final figé (%)', OLD.status;
  END IF;
  IF NEW.status <> OLD.status AND NOT (
        (OLD.status = 'BETTING' AND NEW.status IN ('RUNNING','CANCELLED'))
     OR (OLD.status = 'RUNNING' AND NEW.status IN ('ENDED','CANCELLED'))) THEN
    RAISE EXCEPTION 'game_rounds : transition % -> % interdite', OLD.status, NEW.status;
  END IF;
  IF NEW.status <> 'ENDED' AND (NEW.server_seed IS NOT NULL OR NEW.result_m100 IS NOT NULL) THEN
    RAISE EXCEPTION 'game_rounds : graine et résultat seulement à ENDED';
  END IF;
  IF OLD.started_at IS NOT NULL AND NEW.started_at IS DISTINCT FROM OLD.started_at THEN
    RAISE EXCEPTION 'game_rounds : started_at déjà posé';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER game_rounds_guard_row         BEFORE UPDATE OR DELETE ON game_rounds FOR EACH ROW       EXECUTE FUNCTION game_rounds_guard();
CREATE TRIGGER game_rounds_guard_no_truncate BEFORE TRUNCATE         ON game_rounds FOR EACH STATEMENT EXECUTE FUNCTION game_rounds_guard();

-- Les paris : PLACED→WON|LOST|REFUNDED seulement, colonnes de la mise immuables, états finaux figés.
CREATE FUNCTION bets_guard() RETURNS trigger LANGUAGE plpgsql AS $$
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
CREATE TRIGGER bets_guard_row         BEFORE UPDATE OR DELETE ON bets FOR EACH ROW       EXECUTE FUNCTION bets_guard();
CREATE TRIGGER bets_guard_no_truncate BEFORE TRUNCATE         ON bets FOR EACH STATEMENT EXECUTE FUNCTION bets_guard();

-- migrate:down
-- Destructeur : réservé au local et aux tests, jamais en production.
DROP TABLE bets;
DROP TABLE game_rounds;
DROP FUNCTION bets_guard();
DROP FUNCTION game_rounds_guard();
ALTER TABLE games DROP CONSTRAINT games_config_object, DROP COLUMN config;
