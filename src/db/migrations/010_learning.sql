-- Learning & development (M-LND): quarterly programmes, sessions and attendance, materials and reading,
-- assignments, question banks and timed assessments, continuous assessment and certificates.

CREATE TABLE lnd_programmes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  title text NOT NULL,
  theme text,
  quarter text NOT NULL CHECK (quarter ~ '^\d{4}-Q[1-4]$'),
  description text,
  audience jsonb NOT NULL DEFAULT '{"type":"all"}',      -- who the cohort is: all | departments | roles | users
  weights jsonb NOT NULL DEFAULT '{"attendance":10,"assignments":30,"assessments":50,"reading":10}',   -- continuous assessment weights, summing to 100
  pass_mark int NOT NULL DEFAULT 50 CHECK (pass_mark BETWEEN 1 AND 100),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'closed')),
  owner_id uuid REFERENCES users(id),
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
SELECT enable_tenant_rls('lnd_programmes');

CREATE TABLE lnd_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  programme_id uuid NOT NULL REFERENCES lnd_programmes(id),
  title text NOT NULL,
  description text,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  location text,
  meeting_link text,
  facilitator_id uuid REFERENCES users(id),
  facilitator_name text,                                  -- an outside trainer
  mandatory boolean NOT NULL DEFAULT true,
  status text NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'held', 'cancelled')),
  reminded_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at)
);
CREATE INDEX lnd_sessions_time_idx ON lnd_sessions (company_id, starts_at);
SELECT enable_tenant_rls('lnd_sessions');

-- Invitation, RSVP and attendance for one person at one session
CREATE TABLE lnd_participants (
  session_id uuid NOT NULL REFERENCES lnd_sessions(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id),
  company_id uuid NOT NULL REFERENCES companies(id),
  rsvp text NOT NULL DEFAULT 'pending' CHECK (rsvp IN ('pending', 'yes', 'no')),
  attendance text CHECK (attendance IN ('present', 'late', 'absent', 'excused')),
  note text,
  marked_by uuid,
  marked_at timestamptz,
  PRIMARY KEY (session_id, user_id)
);
CREATE INDEX lnd_participants_user_idx ON lnd_participants (user_id);
SELECT enable_tenant_rls('lnd_participants');

-- Materials are kept by reference (a link); required ones form the reading list
CREATE TABLE lnd_materials (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  programme_id uuid NOT NULL REFERENCES lnd_programmes(id),
  session_id uuid REFERENCES lnd_sessions(id),
  title text NOT NULL,
  kind text NOT NULL DEFAULT 'link' CHECK (kind IN ('link', 'document', 'video', 'reading')),
  url text NOT NULL,
  description text,
  required boolean NOT NULL DEFAULT false,
  position int NOT NULL DEFAULT 0,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
SELECT enable_tenant_rls('lnd_materials');

CREATE TABLE lnd_material_progress (
  material_id uuid NOT NULL REFERENCES lnd_materials(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id),
  company_id uuid NOT NULL REFERENCES companies(id),
  completed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (material_id, user_id)
);
SELECT enable_tenant_rls('lnd_material_progress');

CREATE TABLE lnd_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  programme_id uuid NOT NULL REFERENCES lnd_programmes(id),
  session_id uuid REFERENCES lnd_sessions(id),
  title text NOT NULL,
  instructions text,
  due_at timestamptz NOT NULL,
  max_score numeric(7, 2) NOT NULL DEFAULT 100 CHECK (max_score > 0),
  weight int NOT NULL DEFAULT 1 CHECK (weight > 0),
  allow_late boolean NOT NULL DEFAULT true,
  reminded_at timestamptz,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
SELECT enable_tenant_rls('lnd_assignments');

CREATE TABLE lnd_submissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  assignment_id uuid NOT NULL REFERENCES lnd_assignments(id),
  user_id uuid NOT NULL REFERENCES users(id),
  content text,
  url text,
  submitted_at timestamptz NOT NULL DEFAULT now(),
  late boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted', 'graded')),
  score numeric(7, 2),
  feedback text,
  graded_by uuid,
  graded_at timestamptz,
  UNIQUE (assignment_id, user_id)
);
SELECT enable_tenant_rls('lnd_submissions');

CREATE TABLE lnd_question_banks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  title text NOT NULL,
  description text,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
SELECT enable_tenant_rls('lnd_question_banks');

CREATE TABLE lnd_questions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  bank_id uuid NOT NULL REFERENCES lnd_question_banks(id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('mcq', 'multi', 'short')),
  prompt text NOT NULL,
  options jsonb,                                          -- [{ "key": "a", "text": "..." }]
  correct jsonb,                                          -- ["a"] for mcq/multi; null for short answer
  points numeric(6, 2) NOT NULL DEFAULT 1 CHECK (points > 0),
  explanation text,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX lnd_questions_bank_idx ON lnd_questions (bank_id);
SELECT enable_tenant_rls('lnd_questions');

CREATE TABLE lnd_assessments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  programme_id uuid NOT NULL REFERENCES lnd_programmes(id),
  bank_id uuid NOT NULL REFERENCES lnd_question_banks(id),
  title text NOT NULL,
  instructions text,
  question_count int NOT NULL CHECK (question_count BETWEEN 1 AND 200),
  duration_minutes int NOT NULL CHECK (duration_minutes BETWEEN 1 AND 600),
  pass_mark int NOT NULL DEFAULT 50 CHECK (pass_mark BETWEEN 1 AND 100),
  max_attempts int NOT NULL DEFAULT 1 CHECK (max_attempts BETWEEN 1 AND 20),
  opens_at timestamptz,
  closes_at timestamptz,
  weight int NOT NULL DEFAULT 1 CHECK (weight > 0),
  show_results text NOT NULL DEFAULT 'after_submit' CHECK (show_results IN ('after_submit', 'after_close', 'never')),
  shuffle_options boolean NOT NULL DEFAULT true,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'closed')),
  reminded_at timestamptz,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
SELECT enable_tenant_rls('lnd_assessments');

-- An attempt keeps its own copy of the questions drawn (with the answer key), so editing the bank never changes a result.
CREATE TABLE lnd_attempts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  assessment_id uuid NOT NULL REFERENCES lnd_assessments(id),
  user_id uuid NOT NULL REFERENCES users(id),
  attempt_no int NOT NULL,
  started_at timestamptz NOT NULL DEFAULT now(),
  deadline_at timestamptz NOT NULL,                       -- set by the server when the attempt starts
  submitted_at timestamptz,
  timed_out boolean NOT NULL DEFAULT false,
  questions jsonb NOT NULL,
  answers jsonb NOT NULL DEFAULT '{}',
  marks jsonb NOT NULL DEFAULT '{}',                      -- points awarded per question id
  max_score numeric(8, 2) NOT NULL,
  score numeric(8, 2),
  status text NOT NULL DEFAULT 'in_progress' CHECK (status IN ('in_progress', 'submitted', 'graded')),   -- submitted = waiting for manual marking
  passed boolean,
  graded_by uuid,
  graded_at timestamptz,
  UNIQUE (assessment_id, user_id, attempt_no)
);
CREATE INDEX lnd_attempts_user_idx ON lnd_attempts (user_id, status);
SELECT enable_tenant_rls('lnd_attempts');

CREATE TABLE lnd_certificates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  number text NOT NULL,
  programme_id uuid NOT NULL REFERENCES lnd_programmes(id),
  user_id uuid NOT NULL REFERENCES users(id),
  score numeric(6, 2) NOT NULL,
  issued_at timestamptz NOT NULL DEFAULT now(),
  issued_by uuid,
  UNIQUE (company_id, number),
  UNIQUE (programme_id, user_id)
);
SELECT enable_tenant_rls('lnd_certificates', 'company_id', 'SELECT, INSERT');
