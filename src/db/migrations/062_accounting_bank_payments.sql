-- Accounting step 4 (specification section 11): payments, transfers and receipts that name their bank, with the proof each one needs.

-- one more label for proof: the POS slip
ALTER TABLE acc_attachments DROP CONSTRAINT IF EXISTS acc_attachments_label_check;
ALTER TABLE acc_attachments ADD CONSTRAINT acc_attachments_label_check CHECK (label IN ('receipt', 'invoice', 'quotation', 'teller', 'transfer_confirmation', 'pos_slip', 'photo', 'other'));
ALTER TABLE receipts DROP CONSTRAINT IF EXISTS receipts_label_check;
ALTER TABLE receipts ADD CONSTRAINT receipts_label_check CHECK (label IN ('receipt', 'invoice', 'quotation', 'teller', 'transfer_confirmation', 'pos_slip', 'photo', 'other'));

CREATE TABLE bank_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  payment_no text NOT NULL,
  paid_from_code text NOT NULL,                  -- the bank or cash account; there is no default
  pay_date date NOT NULL,
  payee text NOT NULL,
  method text NOT NULL CHECK (method IN ('transfer', 'cheque', 'pos', 'cash_withdrawal')),
  bank_reference text,
  total_kobo bigint NOT NULL CHECK (total_kobo > 0),       -- what it was for, before withholding tax
  wht_kobo bigint NOT NULL DEFAULT 0 CHECK (wht_kobo >= 0),
  bank_charge_kobo bigint NOT NULL DEFAULT 0 CHECK (bank_charge_kobo >= 0),
  md_exception boolean NOT NULL DEFAULT false,              -- a development bank used for something other than development
  note text,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'returned')),
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, payment_no)
);
SELECT enable_tenant_rls('bank_payments');

CREATE TABLE bank_payment_lines (
  id bigserial PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id),
  payment_id uuid NOT NULL REFERENCES bank_payments(id) ON DELETE CASCADE,
  account_code text NOT NULL,
  description text,
  amount_kobo bigint NOT NULL CHECK (amount_kobo > 0),
  vat_included boolean NOT NULL DEFAULT false,
  estate_id uuid REFERENCES estates(id),
  department_id uuid REFERENCES departments(id)
);
CREATE INDEX bank_payment_lines_idx ON bank_payment_lines (payment_id);
SELECT enable_tenant_rls('bank_payment_lines');

CREATE TABLE bank_transfers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  transfer_no text NOT NULL,
  from_code text NOT NULL,
  to_code text NOT NULL,
  transfer_date date NOT NULL,
  amount_kobo bigint NOT NULL CHECK (amount_kobo > 0),
  bank_reference text,
  note text,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'returned')),
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, transfer_no),
  CHECK (from_code <> to_code)
);
SELECT enable_tenant_rls('bank_transfers');
