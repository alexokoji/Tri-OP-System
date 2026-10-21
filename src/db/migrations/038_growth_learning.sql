-- Growth area: learning gaps. Paper exam scores (LND-04), past results and training records (LND-10), reading assigned to
-- individual people (LND-07) and manual session reminders (LND-02).

-- A paper exam has no question bank or time limit: its scores are entered by the learning team and count like any marked attempt.
ALTER TABLE lnd_assessments ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'online';
ALTER TABLE lnd_assessments ADD CONSTRAINT lnd_assessments_kind_check CHECK (kind IN ('online', 'paper'));
ALTER TABLE lnd_assessments ADD COLUMN IF NOT EXISTS max_score numeric(8, 2);          -- paper exams: the total marks
ALTER TABLE lnd_assessments ADD COLUMN IF NOT EXISTS held_on date;                     -- paper exams: the day it was sat
ALTER TABLE lnd_assessments ALTER COLUMN bank_id DROP NOT NULL;
ALTER TABLE lnd_assessments DROP CONSTRAINT IF EXISTS lnd_assessments_question_count_check;
ALTER TABLE lnd_assessments ADD CONSTRAINT lnd_assessments_question_count_check CHECK (question_count BETWEEN 0 AND 200);
ALTER TABLE lnd_assessments DROP CONSTRAINT IF EXISTS lnd_assessments_duration_minutes_check;
ALTER TABLE lnd_assessments ADD CONSTRAINT lnd_assessments_duration_minutes_check CHECK (duration_minutes BETWEEN 0 AND 600);
ALTER TABLE lnd_assessments ADD CONSTRAINT lnd_assessments_shape_check CHECK (kind = 'paper' OR (bank_id IS NOT NULL AND question_count >= 1 AND duration_minutes >= 1));

ALTER TABLE lnd_attempts ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'online';
ALTER TABLE lnd_attempts ADD CONSTRAINT lnd_attempts_source_check CHECK (source IN ('online', 'paper'));
ALTER TABLE lnd_attempts ADD COLUMN IF NOT EXISTS entered_by uuid REFERENCES users(id);
ALTER TABLE lnd_attempts ADD COLUMN IF NOT EXISTS sat_on date;
ALTER TABLE lnd_attempts ADD COLUMN IF NOT EXISTS note text;
ALTER TABLE lnd_attempts ADD COLUMN IF NOT EXISTS import_batch_id uuid;

-- Manual reminders for a training session (the daily job still reminds everyone the day before)
ALTER TABLE lnd_sessions ADD COLUMN IF NOT EXISTS manual_reminded_at timestamptz;
ALTER TABLE lnd_sessions ADD COLUMN IF NOT EXISTS manual_reminders int NOT NULL DEFAULT 0;

-- Reading assigned to one person with a target date, check-ins as they go, and a short summary on completion
CREATE TABLE lnd_reading_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  user_id uuid NOT NULL REFERENCES users(id),
  programme_id uuid REFERENCES lnd_programmes(id),
  book text NOT NULL,
  author text,
  url text,
  target_date date NOT NULL,
  progress int NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 100),
  summary text,
  status text NOT NULL DEFAULT 'assigned' CHECK (status IN ('assigned', 'reading', 'completed')),
  assigned_by uuid REFERENCES users(id),
  assigned_at timestamptz NOT NULL DEFAULT now(),
  last_checkin_at timestamptz,
  completed_at timestamptz,
  reminded_at timestamptz,
  overdue_notified_at timestamptz,
  CHECK (status <> 'completed' OR (summary IS NOT NULL AND progress = 100))
);
CREATE INDEX lnd_reading_user_idx ON lnd_reading_assignments (company_id, user_id, status);
SELECT enable_tenant_rls('lnd_reading_assignments');

CREATE TABLE lnd_reading_checkins (
  id bigserial PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id),
  assignment_id uuid NOT NULL REFERENCES lnd_reading_assignments(id) ON DELETE CASCADE,
  progress int NOT NULL CHECK (progress BETWEEN 0 AND 100),
  note text,
  at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX lnd_reading_checkins_idx ON lnd_reading_checkins (assignment_id, id);
SELECT enable_tenant_rls('lnd_reading_checkins');

-- Past training that did not happen in Tri-OP (CIDA records and the like), imported from CSV
CREATE TABLE lnd_import_batches (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  kind text NOT NULL CHECK (kind IN ('results', 'training')),
  filename text,
  rows_read int NOT NULL DEFAULT 0,
  imported int NOT NULL DEFAULT 0,
  duplicates int NOT NULL DEFAULT 0,
  errors int NOT NULL DEFAULT 0,
  summary jsonb NOT NULL DEFAULT '{}',
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
SELECT enable_tenant_rls('lnd_import_batches');

CREATE TABLE lnd_training_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  user_id uuid NOT NULL REFERENCES users(id),
  title text NOT NULL,
  quarter text CHECK (quarter IS NULL OR quarter ~ '^\d{4}-Q[1-4]$'),
  completed_on date NOT NULL,
  score numeric(6, 2),
  hours numeric(6, 1),
  provider text,
  notes text,
  source text NOT NULL DEFAULT 'import',
  batch_id uuid REFERENCES lnd_import_batches(id),
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, user_id, title, completed_on)
);
CREATE INDEX lnd_training_user_idx ON lnd_training_records (company_id, user_id, completed_on DESC);
SELECT enable_tenant_rls('lnd_training_records');
