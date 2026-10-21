-- Growth area: appraisal cycles (PRF-03) and the executive weekly digest (RPT-04).

-- A cycle covers a period (for example "H2 2026") and a set of participants. Each participant gets one appraisal that moves
-- through self-review, manager review and calibration, and is then kept as history on the staff profile.
CREATE TABLE appraisal_cycles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  name text NOT NULL,
  description text,
  period_start date NOT NULL,
  period_end date NOT NULL,
  self_due date,
  manager_due date,
  calibration_due date,
  audience jsonb NOT NULL DEFAULT '{"type":"all"}',           -- all | departments | users, as chosen when the cycle was started
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz,
  closed_by uuid REFERENCES users(id),
  UNIQUE (company_id, name),
  CHECK (period_end >= period_start)
);
SELECT enable_tenant_rls('appraisal_cycles');

CREATE TABLE appraisals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  cycle_id uuid NOT NULL REFERENCES appraisal_cycles(id),
  user_id uuid NOT NULL REFERENCES users(id),
  manager_id uuid REFERENCES users(id),                       -- the line manager (else department head) when the cycle started
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'self_submitted', 'manager_done', 'calibrated')),
  self_review text,
  self_rating int CHECK (self_rating BETWEEN 1 AND 5),
  self_submitted_at timestamptz,
  manager_review text,
  manager_rating int CHECK (manager_rating BETWEEN 1 AND 5),
  manager_by uuid REFERENCES users(id),
  manager_submitted_at timestamptz,
  final_rating int CHECK (final_rating BETWEEN 1 AND 5),
  calibration_note text,
  calibrated_by uuid REFERENCES users(id),
  calibrated_at timestamptz,
  reminded_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (cycle_id, user_id)
);
CREATE INDEX appraisals_user_idx ON appraisals (company_id, user_id);
CREATE INDEX appraisals_status_idx ON appraisals (company_id, cycle_id, status);
SELECT enable_tenant_rls('appraisals');

-- A calibrated appraisal is the record of that cycle: it can no longer change or be removed.
CREATE OR REPLACE FUNCTION appraisals_final_lock() RETURNS trigger AS $$
BEGIN
  IF OLD.status = 'calibrated' THEN
    RAISE EXCEPTION 'A calibrated appraisal is final' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER appraisals_final_lock BEFORE UPDATE OR DELETE ON appraisals FOR EACH ROW EXECUTE FUNCTION appraisals_final_lock();

-- The executive weekly digest (RPT-04): compiled from the week's departmental report submissions, kept so it can be viewed,
-- compiled again and emailed. Settings (who gets it and when) are kept in the company settings under weekly_digest.
CREATE TABLE report_digests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  week_start date NOT NULL,
  week_end date NOT NULL,
  content jsonb NOT NULL,
  generated_at timestamptz NOT NULL DEFAULT now(),
  generated_by uuid REFERENCES users(id),                     -- null = compiled automatically
  compiled_times int NOT NULL DEFAULT 1,
  emailed_at timestamptz,
  emailed_count int NOT NULL DEFAULT 0,
  UNIQUE (company_id, week_start)
);
SELECT enable_tenant_rls('report_digests');
