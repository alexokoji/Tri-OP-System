-- Payroll for a month is a run: HR edits it while it is a draft, sends it for approval, and can export it only once it is approved.
-- The approved figures are frozen (snapshot) so the export always matches what was approved.
CREATE TABLE payroll_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  month text NOT NULL CHECK (month ~ '^\d{4}-\d{2}$'),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'pending_approval', 'approved')),
  approval_request_id uuid,
  submitted_by uuid,
  submitted_at timestamptz,
  approved_at timestamptz,
  snapshot jsonb,                       -- the rows as they were when sent for approval
  total_kobo bigint NOT NULL DEFAULT 0,
  employee_count int NOT NULL DEFAULT 0,
  note text,                            -- why it came back (rejected, returned, reopened)
  exported_at timestamptz,
  exported_by uuid,
  export_count int NOT NULL DEFAULT 0,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, month)
);
SELECT enable_tenant_rls('payroll_runs');
