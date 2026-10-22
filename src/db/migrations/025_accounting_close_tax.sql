-- Accounting: period close sign-offs and reopen requests (ACC-05), VAT / WHT remittances (ACC-06).

-- Manual month-end checklist items (accruals reviewed, receivables reviewed ...) are signed off by a named person.
CREATE TABLE period_signoffs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  period_id uuid NOT NULL REFERENCES accounting_periods(id),
  item_key text NOT NULL,
  signed_by uuid NOT NULL REFERENCES users(id),
  signed_at timestamptz NOT NULL DEFAULT now(),
  note text,
  UNIQUE (period_id, item_key)
);
SELECT enable_tenant_rls('period_signoffs');

-- A non-executive asks for a closed period to be reopened; the executives decide through the approvals engine.
CREATE TABLE period_reopen_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  period_id uuid NOT NULL REFERENCES accounting_periods(id),
  reason text NOT NULL,
  requested_by uuid NOT NULL REFERENCES users(id),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'returned')),
  approval_request_id uuid,
  decision_note text,
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX period_reopen_requests_period_idx ON period_reopen_requests (period_id, created_at DESC);
SELECT enable_tenant_rls('period_reopen_requests');

CREATE TABLE tax_remittances (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  tax_type text NOT NULL CHECK (tax_type IN ('VAT', 'WHT')),
  period_month text NOT NULL CHECK (period_month ~ '^\d{4}-\d{2}$'),
  amount_kobo bigint NOT NULL CHECK (amount_kobo > 0),
  details jsonb NOT NULL DEFAULT '{}',               -- the computation behind the amount, as it stood when computed
  due_date date NOT NULL,                            -- the 21st of the following month
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'remitted')),
  reference text,
  remitted_on date,
  bank_account_id uuid REFERENCES bank_accounts(id),
  journal_id uuid REFERENCES journals(id),
  created_by uuid REFERENCES users(id),
  remitted_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, tax_type, period_month)
);
SELECT enable_tenant_rls('tax_remittances');
