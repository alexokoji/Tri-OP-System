-- Accounting step 5 (specification sections 13, 14, 16, 17): plot costing, loans, payroll in the specified shape, and tax codes.

-- ---------- payroll: employer pension, and salaries paid as a separate step ----------
ALTER TABLE payroll_journals ADD COLUMN IF NOT EXISTS employer_pension_kobo bigint NOT NULL DEFAULT 0 CHECK (employer_pension_kobo >= 0);
ALTER TABLE payroll_journals ADD COLUMN IF NOT EXISTS paid_at timestamptz;
ALTER TABLE payroll_journals ADD COLUMN IF NOT EXISTS paid_by uuid REFERENCES users(id);
ALTER TABLE payroll_journals ADD COLUMN IF NOT EXISTS paid_from_code text;
ALTER TABLE payroll_journals DROP CONSTRAINT IF EXISTS payroll_journals_status_check;
ALTER TABLE payroll_journals ADD CONSTRAINT payroll_journals_status_check CHECK (status IN ('pending', 'posted', 'paid', 'rejected', 'returned'));
DROP INDEX IF EXISTS payroll_journals_month_key;
CREATE UNIQUE INDEX payroll_journals_month_key ON payroll_journals (company_id, month) WHERE status IN ('pending', 'posted', 'paid');

-- ---------- plots: what each costs, and the estate cost that was spread over them ----------
CREATE TABLE estate_cost_allocations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  estate_id uuid NOT NULL REFERENCES estates(id),
  method text NOT NULL CHECK (method IN ('equal', 'size')),
  total_kobo bigint NOT NULL CHECK (total_kobo > 0),
  plots_count int NOT NULL CHECK (plots_count > 0),
  note text,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
SELECT enable_tenant_rls('estate_cost_allocations', 'company_id', 'SELECT, INSERT');

-- ---------- loans ----------
CREATE TABLE loans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  loan_no text NOT NULL,
  lender text NOT NULL,
  principal_kobo bigint NOT NULL CHECK (principal_kobo > 0),
  start_date date NOT NULL,
  annual_rate_pct numeric(6,3) NOT NULL CHECK (annual_rate_pct >= 0),
  months int NOT NULL CHECK (months BETWEEN 1 AND 600),
  monthly_payment_kobo bigint NOT NULL CHECK (monthly_payment_kobo > 0),
  account_code text NOT NULL DEFAULT '2500',
  funding text NOT NULL DEFAULT 'none' CHECK (funding IN ('bank', 'opening', 'none')),
  funded_to_code text,
  note text,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'closed')),
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, loan_no)
);
SELECT enable_tenant_rls('loans');

CREATE TABLE loan_installments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  loan_id uuid NOT NULL REFERENCES loans(id) ON DELETE CASCADE,
  seq int NOT NULL,
  due_date date NOT NULL,
  principal_kobo bigint NOT NULL CHECK (principal_kobo >= 0),
  interest_kobo bigint NOT NULL CHECK (interest_kobo >= 0),
  paid_on date,
  paid_from_code text,
  UNIQUE (loan_id, seq)
);
SELECT enable_tenant_rls('loan_installments');

-- ---------- tax codes: the rates are data, not code ----------
CREATE TABLE tax_codes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  name text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('vat', 'wht', 'other')),
  rate_pct numeric(6,3) NOT NULL CHECK (rate_pct >= 0 AND rate_pct <= 100),
  account_code text NOT NULL,
  start_date date NOT NULL,
  end_date date,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (end_date IS NULL OR end_date >= start_date)
);
CREATE INDEX tax_codes_idx ON tax_codes (company_id, kind, start_date);
SELECT enable_tenant_rls('tax_codes');
INSERT INTO tax_codes (company_id, name, kind, rate_pct, account_code, start_date)
SELECT c.id, v.name, v.kind, v.rate, v.acct, DATE '2020-01-01' FROM companies c CROSS JOIN (VALUES
  ('VAT Standard', 'vat', 7.5, '2100'), ('VAT Exempt', 'vat', 0, '2100'), ('VAT Zero-rated', 'vat', 0, '2100'), ('WHT Standard', 'wht', 5, '2110')) AS v(name, kind, rate, acct);
