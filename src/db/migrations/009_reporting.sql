-- Departmental reporting (M-RPT): report templates, the periodic obligations they create, submissions and reviews.
-- Replaces the TR-OPS-REG-001 register: who owes which report, whether it arrived on time, and whether it was accepted.

CREATE TABLE report_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  key text NOT NULL,
  name text NOT NULL,
  description text,
  cadence text NOT NULL CHECK (cadence IN ('weekly', 'monthly', 'quarterly', 'annual', 'adhoc')),
  sections jsonb NOT NULL,                        -- the form: text, number, followups, figures and declaration sections
  submitters jsonb NOT NULL DEFAULT '{"type":"department_heads"}',   -- department_heads | role | users
  department_ids jsonb,                           -- optional filter on who owes it; null = every department
  reviewer text NOT NULL DEFAULT 'line_manager' CHECK (reviewer IN ('line_manager', 'department_head', 'company_executive')),
  due_days_after int NOT NULL DEFAULT 2 CHECK (due_days_after BETWEEN 0 AND 60),   -- days after the period ends
  active boolean NOT NULL DEFAULT true,
  version int NOT NULL DEFAULT 1,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, key)
);
SELECT enable_tenant_rls('report_templates');

CREATE TABLE report_submissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  ref text NOT NULL,
  template_id uuid NOT NULL REFERENCES report_templates(id),
  template_version int NOT NULL,
  sections jsonb NOT NULL,                        -- snapshot of the form at the time the obligation was raised
  title text NOT NULL,
  submitter_id uuid NOT NULL REFERENCES users(id),
  department_id uuid REFERENCES departments(id),
  period_key text NOT NULL,                       -- 2026-W41 | 2026-10 | 2026-Q4 | FY2027 | adhoc-<n>
  period_start date,
  period_end date,
  due_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'due' CHECK (status IN ('due', 'draft', 'submitted', 'returned', 'accepted')),
  content jsonb NOT NULL DEFAULT '{}',
  system_figures jsonb NOT NULL DEFAULT '{}',     -- what the system itself calculated for the figures, kept beside the typed value
  reviewer_id uuid REFERENCES users(id),
  submitted_at timestamptz,
  first_submitted_at timestamptz,
  late boolean NOT NULL DEFAULT false,
  revisions int NOT NULL DEFAULT 0,
  accepted_at timestamptz,
  reminded_at timestamptz,
  overdue_notified_at timestamptz,
  escalated_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, ref),
  UNIQUE (template_id, submitter_id, period_key)
);
CREATE INDEX report_submissions_status_idx ON report_submissions (company_id, status, due_at);
CREATE INDEX report_submissions_submitter_idx ON report_submissions (company_id, submitter_id);
SELECT enable_tenant_rls('report_submissions');

-- Append-only record of every decision, so a returned-and-resubmitted report keeps its full history
CREATE TABLE report_reviews (
  id bigserial PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id),
  submission_id uuid NOT NULL REFERENCES report_submissions(id),
  revision int NOT NULL,
  reviewer_id uuid NOT NULL REFERENCES users(id),
  decision text NOT NULL CHECK (decision IN ('accept', 'return')),
  comment text,
  at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX report_reviews_submission_idx ON report_reviews (submission_id);
CREATE TRIGGER report_reviews_append_only BEFORE UPDATE OR DELETE ON report_reviews
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
SELECT enable_tenant_rls('report_reviews', 'company_id', 'SELECT, INSERT');
