-- HR foundations: employment status (kept apart from the system role), probation, configurable leave policy.

-- ── Employment status and probation ──
-- Everyone already on file stays Confirmed (interns on file become Intern). New hires start Probationary (set by the application).
ALTER TABLE employees
  ADD COLUMN employment_status text NOT NULL DEFAULT 'confirmed' CHECK (employment_status IN ('probationary', 'confirmed', 'intern')),
  ADD COLUMN probation_months int CHECK (probation_months BETWEEN 1 AND 24),     -- null = the company's standard period
  ADD COLUMN probation_end date,                                                 -- the confirmation due date
  ADD COLUMN confirmed_on date,
  ADD COLUMN probation_alerted_at timestamptz,                                   -- advance notice sent to HR
  ADD COLUMN probation_due_alerted_at timestamptz;                               -- "has passed probation" notice (repeated weekly until dealt with)
UPDATE employees SET employment_status = 'intern' WHERE employment_type = 'intern';
CREATE INDEX employees_probation_idx ON employees (company_id, probation_end) WHERE employment_status = 'probationary';

-- Which benefits each status may use. A missing row falls back to the defaults in the application.
CREATE TABLE employment_status_benefits (
  company_id uuid NOT NULL REFERENCES companies(id),
  status text NOT NULL CHECK (status IN ('probationary', 'confirmed', 'intern')),
  benefit text NOT NULL,
  allowed boolean NOT NULL,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, status, benefit)
);
SELECT enable_tenant_rls('employment_status_benefits');

-- The appraisal done at the end of probation, and where it led.
CREATE TABLE probation_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  employee_id uuid NOT NULL REFERENCES employees(id),
  review_date date NOT NULL,
  rating int CHECK (rating BETWEEN 1 AND 5),
  recommendation text NOT NULL CHECK (recommendation IN ('confirm', 'extend', 'not_confirm')),
  summary text NOT NULL,
  extend_to date,
  status text NOT NULL CHECK (status IN ('recorded', 'pending_approval', 'approved', 'rejected', 'returned', 'extended', 'confirmed')),
  approval_request_id uuid,
  reviewed_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX probation_reviews_emp_idx ON probation_reviews (company_id, employee_id, created_at DESC);
SELECT enable_tenant_rls('probation_reviews', 'company_id', 'SELECT, INSERT, UPDATE');

-- ── Leave policy per type ──
ALTER TABLE leave_types
  ADD COLUMN day_basis text NOT NULL DEFAULT 'working' CHECK (day_basis IN ('working', 'calendar')),
  ADD COLUMN eligible_statuses text[] NOT NULL DEFAULT '{probationary,confirmed,intern}',
  ADD COLUMN min_service_months int NOT NULL DEFAULT 0 CHECK (min_service_months >= 0),
  ADD COLUMN min_notice_days int NOT NULL DEFAULT 0 CHECK (min_notice_days >= 0),
  ADD COLUMN max_days_per_request numeric(5, 1),
  ADD COLUMN approval_mode text NOT NULL DEFAULT 'standard' CHECK (approval_mode IN ('standard', 'extended', 'none')),
  ADD COLUMN carry_forward text NOT NULL DEFAULT 'none' CHECK (carry_forward IN ('none', 'limited', 'all')),
  ADD COLUMN carry_limit numeric(5, 1),
  ADD COLUMN carry_expires_months int CHECK (carry_expires_months BETWEEN 1 AND 12),
  ADD COLUMN carry_since_year int,                                                -- carry-forward counts from this year on, so switching it on never back-dates days
  ADD COLUMN description text,
  ADD COLUMN sort_order int NOT NULL DEFAULT 100;
-- Benefits reserved for confirmed staff by default; HR changes this per type in the console.
UPDATE leave_types SET eligible_statuses = '{confirmed}' WHERE key IN ('annual', 'maternity', 'paternity', 'study');

-- The allocation can change from a given year without rewriting past years.
CREATE TABLE leave_type_allocations (
  company_id uuid NOT NULL REFERENCES companies(id),
  leave_type_id uuid NOT NULL REFERENCES leave_types(id) ON DELETE CASCADE,
  from_year int NOT NULL,
  days numeric(5, 1),                                                             -- null = no fixed limit
  set_by uuid,
  set_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (leave_type_id, from_year)
);
SELECT enable_tenant_rls('leave_type_allocations');

-- ── Approval chains for the new flows (companies created later get them from the defaults) ──
INSERT INTO approval_chains (company_id, doc_type, min_amount_kobo, max_amount_kobo, steps)
SELECT c.id, 'leave_request_extended', 0, NULL, '[{"name":"Line manager","line_manager":true,"role":"hr_officer"},{"name":"HR","role":"hr_officer"}]'::jsonb
  FROM companies c WHERE NOT EXISTS (SELECT 1 FROM approval_chains x WHERE x.company_id = c.id AND x.doc_type = 'leave_request_extended');
INSERT INTO approval_chains (company_id, doc_type, min_amount_kobo, max_amount_kobo, steps)
SELECT c.id, 'employee_confirmation', 0, NULL, '[{"name":"Executive approval","role":"company_executive"}]'::jsonb
  FROM companies c WHERE NOT EXISTS (SELECT 1 FROM approval_chains x WHERE x.company_id = c.id AND x.doc_type = 'employee_confirmation');
