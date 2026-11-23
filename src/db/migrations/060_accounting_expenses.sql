-- Accounting step 2 (specification section 8): cash advances and retirement, expense claims, petty cash, receipt inbox, labelled proof on documents.

-- ---------- requisitions: what kind, which estate, and how an advance is closed ----------
ALTER TABLE expense_requisitions ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'supplier_payment' CHECK (kind IN ('cash_advance', 'supplier_payment', 'purchase'));
ALTER TABLE expense_requisitions ADD COLUMN IF NOT EXISTS estate_id uuid REFERENCES estates(id);
ALTER TABLE expense_requisitions ADD COLUMN IF NOT EXISTS paid_from_code text;
ALTER TABLE expense_requisitions ADD COLUMN IF NOT EXISTS spent_kobo bigint;
ALTER TABLE expense_requisitions ADD COLUMN IF NOT EXISTS returned_kobo bigint;
ALTER TABLE expense_requisitions ADD COLUMN IF NOT EXISTS retired_at timestamptz;
ALTER TABLE expense_requisitions ADD COLUMN IF NOT EXISTS retired_by uuid REFERENCES users(id);
ALTER TABLE expense_requisitions ADD COLUMN IF NOT EXISTS retirement_note text;
ALTER TABLE expense_requisitions DROP CONSTRAINT IF EXISTS expense_requisitions_status_check;
ALTER TABLE expense_requisitions ADD CONSTRAINT expense_requisitions_status_check CHECK (status IN ('pending', 'approved', 'rejected', 'returned', 'paid', 'retired'));

-- ---------- proof on any document, with a label (specification 8.4 and 11.5) ----------
CREATE TABLE acc_attachments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  doc_type text NOT NULL,                       -- requisition, claim, voucher, bill, journal, ...
  doc_id text NOT NULL,
  file_id uuid NOT NULL REFERENCES files(id),
  label text NOT NULL CHECK (label IN ('receipt', 'invoice', 'quotation', 'teller', 'transfer_confirmation', 'photo', 'other')),
  note text,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX acc_attachments_doc_idx ON acc_attachments (company_id, doc_type, doc_id);
SELECT enable_tenant_rls('acc_attachments', 'company_id', 'SELECT, INSERT');       -- files can be added, never removed

-- ---------- receipt inbox: receipts uploaded first, matched to a document later ----------
CREATE TABLE receipts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  file_id uuid NOT NULL REFERENCES files(id),
  label text NOT NULL DEFAULT 'receipt' CHECK (label IN ('receipt', 'invoice', 'quotation', 'teller', 'transfer_confirmation', 'photo', 'other')),
  merchant text,
  amount_kobo bigint CHECK (amount_kobo IS NULL OR amount_kobo > 0),
  spent_on date,
  note text,
  uploaded_by uuid NOT NULL REFERENCES users(id),
  status text NOT NULL DEFAULT 'unmatched' CHECK (status IN ('unmatched', 'matched')),
  doc_type text,
  doc_id text,
  matched_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX receipts_status_idx ON receipts (company_id, status, created_at DESC);
SELECT enable_tenant_rls('receipts');

-- ---------- expense claims (spent own money, asking to be paid back) ----------
CREATE TABLE expense_claims (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  claim_no text NOT NULL,
  staff_id uuid NOT NULL REFERENCES users(id),
  department_id uuid REFERENCES departments(id),
  note text,
  total_kobo bigint NOT NULL CHECK (total_kobo > 0),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'returned', 'paid')),
  paid_from_code text,
  paid_at timestamptz,
  paid_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, claim_no)
);
SELECT enable_tenant_rls('expense_claims');

CREATE TABLE expense_claim_lines (
  id bigserial PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id),
  claim_id uuid NOT NULL REFERENCES expense_claims(id) ON DELETE CASCADE,
  spent_on date NOT NULL,
  merchant text NOT NULL,
  account_code text NOT NULL,
  amount_kobo bigint NOT NULL CHECK (amount_kobo > 0),
  vat_included boolean NOT NULL DEFAULT false,
  estate_id uuid REFERENCES estates(id),
  department_id uuid REFERENCES departments(id),
  description text,
  has_receipt boolean NOT NULL DEFAULT false
);
CREATE INDEX expense_claim_lines_claim_idx ON expense_claim_lines (claim_id);
SELECT enable_tenant_rls('expense_claim_lines');

-- ---------- petty cash ----------
CREATE TABLE petty_cash_boxes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  name text NOT NULL,
  account_code text NOT NULL,                    -- a cash account in the chart, for example 1050
  float_kobo bigint NOT NULL CHECK (float_kobo > 0),
  custodian_id uuid REFERENCES users(id),
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, account_code)
);
SELECT enable_tenant_rls('petty_cash_boxes');

CREATE TABLE petty_cash_topups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  topup_no text NOT NULL,
  box_id uuid NOT NULL REFERENCES petty_cash_boxes(id),
  amount_kobo bigint NOT NULL CHECK (amount_kobo > 0),
  paid_from_code text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'returned')),
  requested_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, topup_no)
);
SELECT enable_tenant_rls('petty_cash_topups');

CREATE TABLE petty_cash_vouchers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  voucher_no text NOT NULL,
  box_id uuid NOT NULL REFERENCES petty_cash_boxes(id),
  spent_on date NOT NULL,
  payee text NOT NULL,
  account_code text NOT NULL,
  amount_kobo bigint NOT NULL CHECK (amount_kobo > 0),
  description text,
  estate_id uuid REFERENCES estates(id),
  department_id uuid REFERENCES departments(id),
  has_receipt boolean NOT NULL DEFAULT false,
  topup_id uuid REFERENCES petty_cash_topups(id),
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, voucher_no)
);
CREATE INDEX petty_cash_vouchers_box_idx ON petty_cash_vouchers (box_id, topup_id);
SELECT enable_tenant_rls('petty_cash_vouchers', 'company_id', 'SELECT, INSERT, UPDATE');

CREATE TABLE petty_cash_counts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  box_id uuid NOT NULL REFERENCES petty_cash_boxes(id),
  counted_kobo bigint NOT NULL CHECK (counted_kobo >= 0),
  expected_kobo bigint NOT NULL,
  note text,
  counted_by uuid NOT NULL REFERENCES users(id),
  counted_at timestamptz NOT NULL DEFAULT now()
);
SELECT enable_tenant_rls('petty_cash_counts', 'company_id', 'SELECT, INSERT');
