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
