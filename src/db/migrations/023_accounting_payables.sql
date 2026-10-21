-- Accounting: accounts payable (ACC-02). Vendors (PRD 18.3), bills with lines, scheduled and made payments, historical pricing.
-- Money is bigint kobo. Posting happens through the ledger service; these tables hold the documents behind the journals.

CREATE TABLE vendors (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  vendor_no text NOT NULL,
  name text NOT NULL,
  category text,
  contact_name text,
  email text,
  phone text,
  address text,
  tin text,
  payment_terms_days int NOT NULL DEFAULT 14 CHECK (payment_terms_days BETWEEN 0 AND 365),
  wht_applies boolean NOT NULL DEFAULT false,
  bank_name text,
  bank_account_no text,
  bank_account_name text,
  performance_notes text,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'returned', 'suspended')),
  approved_at timestamptz,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, vendor_no)
);
CREATE UNIQUE INDEX vendors_name_key ON vendors (company_id, lower(name));
SELECT enable_tenant_rls('vendors');

CREATE TABLE bills (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  bill_no text NOT NULL,
  vendor_id uuid NOT NULL REFERENCES vendors(id),
  vendor_invoice_no text,
  description text NOT NULL,
  bill_date date NOT NULL,
  due_date date NOT NULL,
  department_id uuid REFERENCES departments(id),
  amount_kobo bigint NOT NULL CHECK (amount_kobo > 0),            -- before VAT
  vat_kobo bigint NOT NULL DEFAULT 0 CHECK (vat_kobo >= 0),
  wht_kobo bigint NOT NULL DEFAULT 0 CHECK (wht_kobo >= 0),       -- withheld from the vendor, owed to the tax authority
  net_kobo bigint NOT NULL CHECK (net_kobo > 0),                  -- amount + VAT - WHT: what is owed to the vendor
  paid_kobo bigint NOT NULL DEFAULT 0 CHECK (paid_kobo >= 0),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'paid', 'rejected', 'returned', 'void')),
  created_by uuid NOT NULL REFERENCES users(id),
  approved_at timestamptz,
  paid_at timestamptz,
  void_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, bill_no),
  CHECK (paid_kobo <= net_kobo)
);
CREATE INDEX bills_vendor_idx ON bills (company_id, vendor_id);
CREATE INDEX bills_status_idx ON bills (company_id, status, due_date);
CREATE UNIQUE INDEX bills_vendor_invoice_key ON bills (company_id, vendor_id, lower(vendor_invoice_no)) WHERE vendor_invoice_no IS NOT NULL AND status <> 'void';
SELECT enable_tenant_rls('bills');

CREATE TABLE bill_lines (
  id bigserial PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id),
  bill_id uuid NOT NULL REFERENCES bills(id) ON DELETE CASCADE,
  position int NOT NULL DEFAULT 1,
  description text NOT NULL,
  quantity numeric(14, 3) NOT NULL DEFAULT 1 CHECK (quantity > 0),
  unit_cost_kobo bigint NOT NULL CHECK (unit_cost_kobo >= 0),
  amount_kobo bigint NOT NULL CHECK (amount_kobo >= 0),
  expense_account_code text NOT NULL DEFAULT '5200'
);
CREATE INDEX bill_lines_bill_idx ON bill_lines (bill_id);
SELECT enable_tenant_rls('bill_lines');

-- A payment is scheduled for a date, then marked paid (which posts payable against the bank account's ledger account).
CREATE TABLE bill_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  bill_id uuid NOT NULL REFERENCES bills(id),
  amount_kobo bigint NOT NULL CHECK (amount_kobo > 0),
  scheduled_for date NOT NULL,
  bank_account_id uuid,
  status text NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'paid', 'cancelled')),
  paid_on date,
  reference text,
  journal_id uuid,
  created_by uuid REFERENCES users(id),
  paid_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX bill_payments_bill_idx ON bill_payments (bill_id);
CREATE INDEX bill_payments_status_idx ON bill_payments (company_id, status, scheduled_for);
SELECT enable_tenant_rls('bill_payments');

CREATE TABLE vendor_prices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  vendor_id uuid NOT NULL REFERENCES vendors(id),
  item text NOT NULL,
  quantity numeric(14, 3) NOT NULL DEFAULT 1,
  unit_cost_kobo bigint NOT NULL CHECK (unit_cost_kobo >= 0),
  recorded_on date NOT NULL,
  source text NOT NULL DEFAULT 'manual' CHECK (source IN ('bill', 'manual')),
  bill_id uuid REFERENCES bills(id),
  note text,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX vendor_prices_vendor_idx ON vendor_prices (vendor_id, recorded_on DESC);
SELECT enable_tenant_rls('vendor_prices');
