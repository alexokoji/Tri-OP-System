-- Finance & accounting (M-FIN, M-ACC): double-entry ledger, periods, installments, payments

CREATE TABLE accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  code text NOT NULL,
  name text NOT NULL,
  type text NOT NULL CHECK (type IN ('asset', 'liability', 'equity', 'income', 'expense')),
  active boolean NOT NULL DEFAULT true,
  UNIQUE (company_id, code)
);
SELECT enable_tenant_rls('accounts');

CREATE TABLE accounting_periods (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  fy int NOT NULL,                              -- financial year, named by the year it ends in
  month_index int NOT NULL CHECK (month_index BETWEEN 1 AND 12),
  start_date date NOT NULL,
  end_date date NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  closed_by uuid,
  closed_at timestamptz,
  UNIQUE (company_id, start_date)
);
SELECT enable_tenant_rls('accounting_periods');

CREATE TABLE journals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  journal_no text NOT NULL,
  entry_date date NOT NULL,
  period_id uuid NOT NULL REFERENCES accounting_periods(id),
  memo text,
  source_type text NOT NULL,
  source_id text NOT NULL,
  reverses_id uuid REFERENCES journals(id),
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, journal_no),
  UNIQUE (company_id, source_type, source_id)   -- idempotent posting
);
SELECT enable_tenant_rls('journals', 'company_id', 'SELECT, INSERT');

CREATE TABLE journal_lines (
  id bigserial PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id),
  journal_id uuid NOT NULL REFERENCES journals(id),
  account_id uuid NOT NULL REFERENCES accounts(id),
  debit_kobo bigint NOT NULL DEFAULT 0 CHECK (debit_kobo >= 0),
  credit_kobo bigint NOT NULL DEFAULT 0 CHECK (credit_kobo >= 0),
  memo text,
  CHECK (debit_kobo = 0 OR credit_kobo = 0),
  CHECK (debit_kobo + credit_kobo > 0)
);
CREATE INDEX journal_lines_account_idx ON journal_lines (company_id, account_id);
CREATE INDEX journal_lines_journal_idx ON journal_lines (journal_id);
SELECT enable_tenant_rls('journal_lines', 'company_id', 'SELECT, INSERT');

-- The ledger is append-only; corrections are reversing journals.
CREATE TRIGGER journals_append_only BEFORE UPDATE OR DELETE ON journals
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
CREATE TRIGGER journal_lines_append_only BEFORE UPDATE OR DELETE ON journal_lines
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- No postings into a closed period.
CREATE OR REPLACE FUNCTION check_period_open() RETURNS trigger AS $$
DECLARE s text;
BEGIN
  SELECT status INTO s FROM accounting_periods WHERE id = NEW.period_id;
  IF s = 'closed' THEN
    RAISE EXCEPTION 'accounting period is closed' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER journals_period_open BEFORE INSERT ON journals
  FOR EACH ROW EXECUTE FUNCTION check_period_open();

-- Every journal must balance at commit.
CREATE OR REPLACE FUNCTION check_journal_balanced() RETURNS trigger AS $$
DECLARE d bigint; c bigint;
BEGIN
  SELECT coalesce(sum(debit_kobo), 0), coalesce(sum(credit_kobo), 0) INTO d, c
    FROM journal_lines WHERE journal_id = NEW.journal_id;
  IF d <> c THEN
    RAISE EXCEPTION 'journal % does not balance (% debit vs % credit)', NEW.journal_id, d, c
      USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END $$ LANGUAGE plpgsql;
CREATE CONSTRAINT TRIGGER journal_lines_balanced AFTER INSERT ON journal_lines
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION check_journal_balanced();

-- Posting rules are data: event -> debit/credit accounts
CREATE TABLE posting_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  event_type text NOT NULL,
  debit_account_code text NOT NULL,
  credit_account_code text NOT NULL,
  description text,
  UNIQUE (company_id, event_type)
);
SELECT enable_tenant_rls('posting_rules');

-- Installment schedule published by Tri-Pay for each sale
CREATE TABLE sale_installments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  sale_id uuid NOT NULL REFERENCES sales(id),
  seq int NOT NULL,
  due_date date NOT NULL,
  amount_kobo bigint NOT NULL CHECK (amount_kobo > 0),
  paid_kobo bigint NOT NULL DEFAULT 0,
  UNIQUE (sale_id, seq),
  CHECK (paid_kobo <= amount_kobo)
);
CREATE INDEX sale_installments_due_idx ON sale_installments (company_id, due_date);
SELECT enable_tenant_rls('sale_installments');

-- Mirror of Tri-Pay payment state. Nothing counts as paid until Finance confirms (status = confirmed).
CREATE TABLE client_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  sale_id uuid NOT NULL REFERENCES sales(id),
  external_ref text NOT NULL,                    -- Tri-Pay payment id, or OFFLINE-<n>
  amount_kobo bigint NOT NULL CHECK (amount_kobo > 0),
  channel text NOT NULL DEFAULT 'tripay' CHECK (channel IN ('tripay', 'cash', 'bank_lodgement')),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'confirmed', 'rejected')),
  proof_url text,
  reject_reason text,
  paid_on date,
  confirmed_at timestamptz,
  receipt_ref text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, external_ref)
);
CREATE INDEX client_payments_sale_idx ON client_payments (sale_id, status);
SELECT enable_tenant_rls('client_payments');

CREATE TABLE expense_requisitions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  req_no text NOT NULL,
  department_id uuid REFERENCES departments(id),
  requested_by uuid NOT NULL REFERENCES users(id),
  title text NOT NULL,
  justification text,
  items jsonb NOT NULL DEFAULT '[]',
  amount_kobo bigint NOT NULL CHECK (amount_kobo > 0),
  expense_account_code text NOT NULL DEFAULT '5200',
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'approved', 'rejected', 'returned', 'paid')),
  paid_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, req_no)
);
SELECT enable_tenant_rls('expense_requisitions');

CREATE TABLE commission_payouts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  external_ref text NOT NULL,                    -- Tri-Pay commission schedule line
  sale_id uuid REFERENCES sales(id),
  realtor_ref text NOT NULL,
  amount_kobo bigint NOT NULL CHECK (amount_kobo > 0),
  status text NOT NULL DEFAULT 'calculated' CHECK (status IN ('calculated', 'approved', 'paid')),
  approved_by_ref text,
  approved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, external_ref)
);
SELECT enable_tenant_rls('commission_payouts');

CREATE TABLE manual_journals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  entry_date date NOT NULL,
  memo text NOT NULL,
  lines jsonb NOT NULL,                          -- [{ account_code, debit_kobo, credit_kobo }]
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'posted', 'rejected', 'returned')),
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
SELECT enable_tenant_rls('manual_journals');
