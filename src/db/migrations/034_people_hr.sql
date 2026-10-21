-- People (HR-08 exit access control, HR-06 biometric import).

-- The digital exit authorisation slip (TRC-OPS-POL-004): issued by HR, cleared by HR, IT, Finance and the line manager,
-- completed when every clearance is in. Cards and access are tracked on it; anything left open becomes an exception.
CREATE TABLE exit_slips (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  slip_no text NOT NULL,
  employee_id uuid NOT NULL REFERENCES employees(id),
  last_day date NOT NULL,
  reason text,
  status text NOT NULL DEFAULT 'in_progress' CHECK (status IN ('in_progress', 'completed', 'cancelled')),
  clearance jsonb NOT NULL DEFAULT '{}',                  -- { "HR": { "by": uuid, "at": ts }, "IT": ..., "Finance": ..., "Line manager": ... }
  access text NOT NULL DEFAULT 'active' CHECK (access IN ('active', 'revoked')),
  access_revoked_at timestamptz,
  access_revoked_by uuid,
  issued_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  completed_by uuid,
  UNIQUE (company_id, slip_no)
);
CREATE UNIQUE INDEX exit_slips_open_key ON exit_slips (employee_id) WHERE status = 'in_progress';
CREATE INDEX exit_slips_day_idx ON exit_slips (company_id, last_day DESC);
SELECT enable_tenant_rls('exit_slips');

-- Access cards, badges and gate passes issued to the leaver: issue and return are each recorded with who and when.
CREATE TABLE exit_cards (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  slip_id uuid NOT NULL REFERENCES exit_slips(id) ON DELETE CASCADE,
  card_type text NOT NULL DEFAULT 'Access card',
  card_no text,
  status text NOT NULL DEFAULT 'issued' CHECK (status IN ('issued', 'returned', 'lost')),
  issued_on date,
  returned_on date,
  received_by uuid,
  note text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX exit_cards_slip_idx ON exit_cards (slip_id);
SELECT enable_tenant_rls('exit_cards');

-- Exceptions register: an exit that closed with something outstanding, or anything HR chooses to log.
CREATE TABLE exit_exceptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  slip_id uuid REFERENCES exit_slips(id),
  employee_id uuid REFERENCES employees(id),
  who text NOT NULL,
  reason text NOT NULL,
  occurred_on date NOT NULL DEFAULT current_date,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  auto boolean NOT NULL DEFAULT false,                    -- raised by the system when an exit was completed with cards or access outstanding
  logged_by uuid,
  closed_by uuid,
  closed_at timestamptz,
  closing_note text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX exit_exceptions_idx ON exit_exceptions (company_id, status, occurred_on DESC);
SELECT enable_tenant_rls('exit_exceptions');

-- Biometric device imports (HR-06). Each raw punch is kept once, so importing the same log twice adds nothing.
CREATE TABLE attendance_imports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  file_name text,
  file_sha256 text,
  mode text NOT NULL DEFAULT 'office',
  rows_total int NOT NULL DEFAULT 0,
  punches_new int NOT NULL DEFAULT 0,
  duplicates int NOT NULL DEFAULT 0,
  days_created int NOT NULL DEFAULT 0,
  days_updated int NOT NULL DEFAULT 0,
  days_unchanged int NOT NULL DEFAULT 0,
  error_count int NOT NULL DEFAULT 0,
  errors jsonb NOT NULL DEFAULT '[]',                     -- first 200: { row, message }
  mapping jsonb NOT NULL DEFAULT '{}',
  imported_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
SELECT enable_tenant_rls('attendance_imports', 'company_id', 'SELECT, INSERT');

CREATE TABLE attendance_punches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  import_id uuid NOT NULL REFERENCES attendance_imports(id),
  employee_id uuid NOT NULL REFERENCES employees(id),
  punched_at timestamptz NOT NULL,
  direction text CHECK (direction IN ('in', 'out')),
  device text,
  UNIQUE (company_id, employee_id, punched_at)
);
CREATE INDEX attendance_punches_import_idx ON attendance_punches (import_id);
SELECT enable_tenant_rls('attendance_punches', 'company_id', 'SELECT, INSERT');
