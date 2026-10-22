-- FIN-05 invoices for other income, FIN-09 departmental budgets

CREATE TABLE invoices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  invoice_no text,                                -- sequential, given when the invoice is issued (drafts have none)
  customer_name text NOT NULL,
  customer_ref text,                              -- client id, property or contract reference
  income_type text NOT NULL CHECK (income_type IN ('facility_management', 'consultancy', 'rent', 'other')),
  description text,
  issue_date date,
  due_date date NOT NULL,
  terms_days int NOT NULL DEFAULT 14,
  subtotal_kobo bigint NOT NULL DEFAULT 0 CHECK (subtotal_kobo >= 0),
  vat_rate numeric(5,2) NOT NULL DEFAULT 0,
  vat_kobo bigint NOT NULL DEFAULT 0 CHECK (vat_kobo >= 0),
  total_kobo bigint NOT NULL DEFAULT 0 CHECK (total_kobo >= 0),
  paid_kobo bigint NOT NULL DEFAULT 0 CHECK (paid_kobo >= 0),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'issued', 'part_paid', 'paid', 'void')),
  issued_by uuid REFERENCES users(id),
  issued_at timestamptz,
  void_reason text,
  voided_by uuid REFERENCES users(id),
  voided_at timestamptz,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (paid_kobo <= total_kobo)
);
CREATE UNIQUE INDEX invoices_no_idx ON invoices (company_id, invoice_no) WHERE invoice_no IS NOT NULL;
CREATE INDEX invoices_status_idx ON invoices (company_id, status, due_date);
SELECT enable_tenant_rls('invoices');

CREATE TABLE invoice_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  invoice_id uuid NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  seq int NOT NULL,
  description text NOT NULL,
  quantity numeric(12,3) NOT NULL DEFAULT 1 CHECK (quantity > 0),
  unit_price_kobo bigint NOT NULL CHECK (unit_price_kobo >= 0),
  amount_kobo bigint NOT NULL CHECK (amount_kobo >= 0),
  UNIQUE (invoice_id, seq)
);
SELECT enable_tenant_rls('invoice_lines');

-- Payments against invoices are recorded outside Tri-Pay, so a second finance officer must approve each one (like FIN-03).
CREATE TABLE invoice_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  invoice_id uuid NOT NULL REFERENCES invoices(id),
  amount_kobo bigint NOT NULL CHECK (amount_kobo > 0),
  method text NOT NULL DEFAULT 'bank_transfer' CHECK (method IN ('bank_transfer', 'cash', 'cheque', 'pos')),
  paid_on date NOT NULL,
  reference text,
  note text,
  proof_file text,                                -- file:<uuid>
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'confirmed', 'rejected')),
  reject_reason text,
  receipt_no text,
  recorded_by uuid REFERENCES users(id),
  confirmed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX invoice_payments_invoice_idx ON invoice_payments (invoice_id, status);
SELECT enable_tenant_rls('invoice_payments');

CREATE TABLE budgets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  fy int NOT NULL,                                -- named by the year it ends in (FY2027 = 1 Jul 2026 - 30 Jun 2027)
  department_id uuid NOT NULL REFERENCES departments(id),
  category text NOT NULL,
  amount_kobo bigint NOT NULL CHECK (amount_kobo >= 0),
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, fy, department_id, category)
);
SELECT enable_tenant_rls('budgets');

-- Every change to a budget line: requests (through the approvals engine) and direct settings by an executive.
CREATE TABLE budget_changes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  fy int NOT NULL,
  department_id uuid NOT NULL REFERENCES departments(id),
  category text NOT NULL,
  current_kobo bigint NOT NULL DEFAULT 0,
  requested_kobo bigint NOT NULL CHECK (requested_kobo >= 0),
  reason text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'returned')),
  direct boolean NOT NULL DEFAULT false,           -- set directly by an executive, no request
  requested_by uuid NOT NULL REFERENCES users(id),
  decided_at timestamptz,
  decision_note text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX budget_changes_fy_idx ON budget_changes (company_id, fy, status);
SELECT enable_tenant_rls('budget_changes');
