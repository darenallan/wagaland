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
