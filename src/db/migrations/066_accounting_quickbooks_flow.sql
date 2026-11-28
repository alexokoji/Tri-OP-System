-- Bank rules, pay runs, recurring entries and the undo of a reconciliation sign-off (the QuickBooks-style flow the accountant asked for).

-- ───────── Bank rules: a statement line that matches is suggested an entry, or given it straight away ─────────
CREATE TABLE bank_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  name text NOT NULL,
  bank_account_id uuid REFERENCES bank_accounts(id),          -- null = every bank account
  direction text NOT NULL DEFAULT 'any' CHECK (direction IN ('in', 'out', 'any')),
  match_type text NOT NULL DEFAULT 'contains' CHECK (match_type IN ('contains', 'starts_with', 'equals')),
  match_text text NOT NULL,
  min_kobo bigint,
  max_kobo bigint,
  action text NOT NULL DEFAULT 'entry' CHECK (action IN ('entry', 'transfer')),
  account_code text NOT NULL,                                  -- the other side: an income or expense account, or the other bank's ledger account
  memo text,
  auto_apply boolean NOT NULL DEFAULT false,
  active boolean NOT NULL DEFAULT true,
  priority int NOT NULL DEFAULT 100,
  times_used int NOT NULL DEFAULT 0,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
SELECT enable_tenant_rls('bank_rules');
ALTER TABLE bank_transactions ADD COLUMN rule_id uuid REFERENCES bank_rules(id) ON DELETE SET NULL;

-- ───────── Pay runs: several approved bills paid together, with a file for the bank ─────────
CREATE TABLE pay_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  run_no text NOT NULL,
  bank_account_id uuid NOT NULL REFERENCES bank_accounts(id),
  pay_date date NOT NULL,
  status text NOT NULL DEFAULT 'prepared' CHECK (status IN ('prepared', 'paid', 'cancelled')),
  total_kobo bigint NOT NULL DEFAULT 0,
  note text,
  reference text,
  created_by uuid REFERENCES users(id),
  paid_by uuid REFERENCES users(id),
  paid_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, run_no)
);
SELECT enable_tenant_rls('pay_runs');
ALTER TABLE bill_payments ADD COLUMN pay_run_id uuid REFERENCES pay_runs(id);

-- ───────── Recurring journals and bills ─────────
CREATE TABLE recurring_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  kind text NOT NULL CHECK (kind IN ('journal', 'bill')),
  name text NOT NULL,
  frequency text NOT NULL CHECK (frequency IN ('weekly', 'monthly', 'quarterly', 'yearly')),
  next_date date NOT NULL,
  end_date date,
  payload jsonb NOT NULL,
  active boolean NOT NULL DEFAULT true,
  last_run_on date,
  runs int NOT NULL DEFAULT 0,
  last_error text,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
SELECT enable_tenant_rls('recurring_templates');

-- ───────── Undo of a reconciliation sign-off (kept in the history, never deleted) ─────────
ALTER TABLE bank_reconciliations ADD COLUMN voided_at timestamptz, ADD COLUMN voided_by uuid REFERENCES users(id), ADD COLUMN void_reason text;
CREATE TABLE reconciliation_undo_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  reconciliation_id uuid NOT NULL REFERENCES bank_reconciliations(id),
  reason text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'returned')),
  requested_by uuid NOT NULL REFERENCES users(id),
  decision_note text,
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
SELECT enable_tenant_rls('reconciliation_undo_requests');
