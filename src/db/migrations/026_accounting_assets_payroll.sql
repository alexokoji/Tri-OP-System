-- Accounting: fixed assets and depreciation (ACC-08, OPS-14), payroll journal (ACC-07), and the accounts and approval chains
-- the accounting area needs in companies that already exist (new companies get them the first time they are used).

CREATE TABLE fixed_assets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  asset_tag text NOT NULL,
  name text NOT NULL,
  category text NOT NULL DEFAULT 'Equipment',
  description text,
  serial_no text,
  supplier text,
  location text,
  acquired_on date NOT NULL,
  cost_kobo bigint NOT NULL CHECK (cost_kobo > 0),
  residual_kobo bigint NOT NULL DEFAULT 0 CHECK (residual_kobo >= 0),
  life_months int NOT NULL CHECK (life_months BETWEEN 1 AND 600),
  method text NOT NULL DEFAULT 'straight_line' CHECK (method IN ('straight_line')),
  accumulated_kobo bigint NOT NULL DEFAULT 0 CHECK (accumulated_kobo >= 0),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disposed')),
  asset_account_code text NOT NULL DEFAULT '1500',
  accumulated_account_code text NOT NULL DEFAULT '1510',
  expense_account_code text NOT NULL DEFAULT '5500',
  funding text,
  purchase_journal_id uuid REFERENCES journals(id),
  assigned_to uuid REFERENCES employees(id),          -- the current holder
  disposed_on date,
  disposal_proceeds_kobo bigint,
  disposal_reason text,
  disposal_journal_id uuid REFERENCES journals(id),
  disposed_by uuid REFERENCES users(id),
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, asset_tag),
  CHECK (residual_kobo <= cost_kobo),
  CHECK (accumulated_kobo <= cost_kobo - residual_kobo)
);
SELECT enable_tenant_rls('fixed_assets');

-- Who held an asset and when: the history is never overwritten.
CREATE TABLE asset_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  asset_id uuid NOT NULL REFERENCES fixed_assets(id),
  employee_id uuid NOT NULL REFERENCES employees(id),
  assigned_on date NOT NULL,
  returned_on date,
  condition_out text,
  condition_in text,
  note text,
  assigned_by uuid REFERENCES users(id),
  returned_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX asset_assignments_asset_idx ON asset_assignments (asset_id, assigned_on DESC);
CREATE INDEX asset_assignments_employee_idx ON asset_assignments (employee_id);
SELECT enable_tenant_rls('asset_assignments');

CREATE TABLE asset_depreciation (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  asset_id uuid NOT NULL REFERENCES fixed_assets(id),
  period_month text NOT NULL CHECK (period_month ~ '^\d{4}-\d{2}$'),
  amount_kobo bigint NOT NULL CHECK (amount_kobo > 0),
  journal_id uuid REFERENCES journals(id),
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (asset_id, period_month)
);
SELECT enable_tenant_rls('asset_depreciation');

-- The payroll journal is built from HR's payroll export (HR-07); Tri-OP does not run payroll. The totals the payroll provider
-- returns (PAYE, pension, other deductions) are entered here, and the journal posts once the approval chain has signed.
CREATE TABLE payroll_journals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  payroll_no text NOT NULL,
  month text NOT NULL CHECK (month ~ '^\d{4}-\d{2}$'),
  entry_date date NOT NULL,
  gross_kobo bigint NOT NULL CHECK (gross_kobo > 0),
  paye_kobo bigint NOT NULL DEFAULT 0 CHECK (paye_kobo >= 0),
  pension_kobo bigint NOT NULL DEFAULT 0 CHECK (pension_kobo >= 0),
  other_deductions_kobo bigint NOT NULL DEFAULT 0 CHECK (other_deductions_kobo >= 0),
  net_kobo bigint NOT NULL CHECK (net_kobo >= 0),
  bank_account_id uuid REFERENCES bank_accounts(id),
  note text,
  export_snapshot jsonb NOT NULL DEFAULT '{}',        -- headcount and totals of the HR export this journal was built from
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'posted', 'rejected', 'returned')),
  journal_id uuid REFERENCES journals(id),
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, payroll_no),
  CHECK (paye_kobo + pension_kobo + other_deductions_kobo <= gross_kobo)
);
CREATE UNIQUE INDEX payroll_journals_month_key ON payroll_journals (company_id, month) WHERE status IN ('pending', 'posted');
SELECT enable_tenant_rls('payroll_journals');

-- Accounts the accounting area posts to, added to every company that already exists.
INSERT INTO accounts (company_id, code, name, type)
SELECT c.id, v.code, v.name, v.type
  FROM companies c CROSS JOIN (VALUES
    ('1030', 'Bank – Operations', 'asset'),
    ('1300', 'VAT input (recoverable)', 'asset'),
    ('1500', 'Fixed assets – cost', 'asset'),
    ('1510', 'Accumulated depreciation', 'asset'),
    ('2310', 'Withholding tax payable', 'liability'),
    ('2400', 'Payroll deductions payable', 'liability'),
    ('4200', 'Gain / (loss) on asset disposal', 'income'),
    ('4300', 'Interest income', 'income'),
    ('5250', 'Bank charges', 'expense'),
    ('5500', 'Depreciation expense', 'expense')
  ) AS v(code, name, type)
ON CONFLICT (company_id, code) DO NOTHING;

-- Approval chains for the documents raised here (never overwrites a company's own chains).
INSERT INTO approval_chains (company_id, doc_type, min_amount_kobo, max_amount_kobo, steps)
SELECT c.id, v.doc_type, v.min_kobo, v.max_kobo, v.steps::jsonb
  FROM companies c CROSS JOIN (VALUES
    ('vendor', 0, NULL::bigint, '[{"name":"Finance review","role":"finance_officer"}]'),
    ('vendor_bill', 0, 100000000::bigint, '[{"name":"Finance review","role":"finance_officer"}]'),
    ('vendor_bill', 100000000, NULL::bigint, '[{"name":"Finance review","role":"finance_officer"},{"name":"Executive approval","role":"company_executive"}]'),
    ('payroll_journal', 0, NULL::bigint, '[{"name":"Finance review","role":"finance_officer"},{"name":"Executive approval","role":"company_executive"}]'),
    ('period_reopen', 0, NULL::bigint, '[{"name":"Executive approval","role":"company_executive"}]')
  ) AS v(doc_type, min_kobo, max_kobo, steps)
 WHERE NOT EXISTS (SELECT 1 FROM approval_chains a WHERE a.company_id = c.id AND a.doc_type = v.doc_type);
