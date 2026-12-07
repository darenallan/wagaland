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
