-- Staff loans: an employee asks the company for a loan; HR, Finance and Management review it; Finance disburses it;
-- the employee acknowledges it; it is repaid monthly (normally through payroll). (The earlier `loans` table is the company's own bank borrowing.)

CREATE TABLE staff_loans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  loan_no text NOT NULL,
  employee_id uuid NOT NULL REFERENCES employees(id),
  -- what the employee looked like when they applied
  designation text,
  department text,
  monthly_salary_kobo bigint NOT NULL CHECK (monthly_salary_kobo > 0),
  max_eligible_kobo bigint NOT NULL,
  amount_kobo bigint NOT NULL CHECK (amount_kobo > 0),
  proposed_months int NOT NULL CHECK (proposed_months > 0),
  reason text NOT NULL,
  supporting_info text,
  status text NOT NULL DEFAULT 'in_review' CHECK (status IN ('in_review', 'returned', 'rejected', 'approved', 'confirmed', 'disbursed', 'repaying', 'repaid', 'cancelled')),
  approval_request_id uuid,
  decision_note text,
  -- agreed repayment terms (HR sets them while the loan is being reviewed)
  deduction_mode text CHECK (deduction_mode IN ('percent', 'fixed')),
  deduction_value numeric(14, 2),                 -- a percentage of salary, or an amount in kobo
  monthly_repayment_kobo bigint,
  repayment_months int,
  first_deduction_month text CHECK (first_deduction_month ~ '^\d{4}-\d{2}$'),
  terms_set_by uuid, terms_set_at timestamptz,
  submitted_at timestamptz NOT NULL DEFAULT now(),
  approved_at timestamptz,
  confirmed_by uuid, confirmed_at timestamptz,
  disbursed_by uuid, disbursed_at timestamptz, disbursed_on date, disbursement_method text, disbursement_reference text,
  acknowledged_at timestamptz,
  repaid_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, loan_no)
);
CREATE INDEX staff_loans_emp_idx ON staff_loans (company_id, employee_id, created_at DESC);
CREATE INDEX staff_loans_status_idx ON staff_loans (company_id, status);
SELECT enable_tenant_rls('staff_loans', 'company_id', 'SELECT, INSERT, UPDATE');

CREATE TABLE staff_loan_installments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  loan_id uuid NOT NULL REFERENCES staff_loans(id),
  seq int NOT NULL,
  due_month text NOT NULL CHECK (due_month ~ '^\d{4}-\d{2}$'),
  due_date date NOT NULL,
  amount_kobo bigint NOT NULL CHECK (amount_kobo > 0),
  paid_kobo bigint NOT NULL DEFAULT 0,
  overdue_alerted_at timestamptz,
  UNIQUE (loan_id, seq)
);
SELECT enable_tenant_rls('staff_loan_installments', 'company_id', 'SELECT, INSERT, UPDATE, DELETE');

-- Each row is the part of a payment that went to one instalment (a payment that covers two instalments is two rows with the same batch_id).
CREATE TABLE staff_loan_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  loan_id uuid NOT NULL REFERENCES staff_loans(id),
  installment_id uuid REFERENCES staff_loan_installments(id),
  batch_id uuid NOT NULL,
  amount_kobo bigint NOT NULL CHECK (amount_kobo > 0),
  paid_on date NOT NULL,
  method text NOT NULL CHECK (method IN ('payroll', 'cash', 'transfer', 'other')),
  payroll_month text,
  reference text,
  note text,
  recorded_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX staff_loan_payments_loan_idx ON staff_loan_payments (loan_id, paid_on);
SELECT enable_tenant_rls('staff_loan_payments', 'company_id', 'SELECT, INSERT, UPDATE, DELETE');

-- HR review, then Finance review, then Management approval.
INSERT INTO approval_chains (company_id, doc_type, min_amount_kobo, max_amount_kobo, steps)
SELECT c.id, 'employee_loan', 0, NULL, '[{"name":"HR review","role":"hr_officer"},{"name":"Finance review","role":"finance_officer"},{"name":"Management approval","role":"company_executive"}]'::jsonb
  FROM companies c WHERE NOT EXISTS (SELECT 1 FROM approval_chains x WHERE x.company_id = c.id AND x.doc_type = 'employee_loan');
