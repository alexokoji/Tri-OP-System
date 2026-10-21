-- Accounting: bank accounts, statement import and reconciliation (ACC-03).

CREATE TABLE bank_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  name text NOT NULL,
  bank_name text NOT NULL,
  account_no text NOT NULL,
  account_name text,
  ledger_account_code text NOT NULL,                 -- the chart-of-accounts asset account this bank account is booked to
  currency text NOT NULL DEFAULT 'NGN',
  opening_balance_kobo bigint NOT NULL DEFAULT 0,    -- statement balance just before the first imported line
  opening_date date,
  active boolean NOT NULL DEFAULT true,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, bank_name, account_no)
);
SELECT enable_tenant_rls('bank_accounts');

CREATE TABLE bank_import_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  bank_account_id uuid NOT NULL REFERENCES bank_accounts(id),
  file_name text,
  file_kind text,
  mapping jsonb NOT NULL DEFAULT '{}',
  rows_total int NOT NULL DEFAULT 0,
  rows_imported int NOT NULL DEFAULT 0,
  rows_duplicate int NOT NULL DEFAULT 0,
  rows_invalid int NOT NULL DEFAULT 0,
  errors jsonb NOT NULL DEFAULT '[]',
  imported_by uuid REFERENCES users(id),
  imported_at timestamptz NOT NULL DEFAULT now()
);
SELECT enable_tenant_rls('bank_import_batches');

-- Amounts are signed from the bank's point of view of the company: money in is positive, money out is negative.
CREATE TABLE bank_transactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  bank_account_id uuid NOT NULL REFERENCES bank_accounts(id),
  batch_id uuid REFERENCES bank_import_batches(id),
  txn_date date NOT NULL,
  description text NOT NULL,
  reference text,
  amount_kobo bigint NOT NULL CHECK (amount_kobo <> 0),
  balance_kobo bigint,
  fingerprint text NOT NULL,                         -- duplicate protection: the same line is never imported twice
  status text NOT NULL DEFAULT 'unmatched' CHECK (status IN ('unmatched', 'matched', 'ignored')),
  journal_id uuid REFERENCES journals(id),
  matched_by uuid REFERENCES users(id),
  matched_at timestamptz,
  note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (bank_account_id, fingerprint)
);
CREATE INDEX bank_transactions_account_idx ON bank_transactions (company_id, bank_account_id, txn_date);
CREATE UNIQUE INDEX bank_transactions_journal_key ON bank_transactions (bank_account_id, journal_id) WHERE journal_id IS NOT NULL;
SELECT enable_tenant_rls('bank_transactions');

-- A signed-off reconciliation: the report as it stood when the accountant accepted it.
CREATE TABLE bank_reconciliations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  bank_account_id uuid NOT NULL REFERENCES bank_accounts(id),
  as_of date NOT NULL,
  statement_balance_kobo bigint NOT NULL,
  ledger_balance_kobo bigint NOT NULL,
  unmatched_bank_kobo bigint NOT NULL DEFAULT 0,
  unmatched_ledger_kobo bigint NOT NULL DEFAULT 0,
  difference_kobo bigint NOT NULL DEFAULT 0,
  ignored_count int NOT NULL DEFAULT 0,
  note text,
  signed_off_by uuid REFERENCES users(id),
  signed_off_at timestamptz NOT NULL DEFAULT now()
);
SELECT enable_tenant_rls('bank_reconciliations');

ALTER TABLE bill_payments ADD CONSTRAINT bill_payments_bank_fk FOREIGN KEY (bank_account_id) REFERENCES bank_accounts(id);
