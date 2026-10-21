-- Platform: numbering configuration, lookup lists, API tokens, scheduled reports (PLT-05, DSH-05).

-- Per-key format for the numbering sequences. NumberingService reads it, so editing it changes the numbers issued.
CREATE TABLE numbering_config (
  company_id uuid NOT NULL REFERENCES companies(id),
  key text NOT NULL,
  prefix text NOT NULL,
  pad int NOT NULL DEFAULT 5 CHECK (pad BETWEEN 1 AND 10),
  reset_policy text NOT NULL DEFAULT 'yearly' CHECK (reset_policy IN ('yearly', 'never')),
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, key)
);
SELECT enable_tenant_rls('numbering_config');

CREATE TABLE lookup_values (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  list_key text NOT NULL,
  value text NOT NULL,
  position int NOT NULL DEFAULT 0,
  active boolean NOT NULL DEFAULT true,
  UNIQUE (company_id, list_key, value)
);
SELECT enable_tenant_rls('lookup_values');

-- Brief 8.2: tokens for other systems. Only a hash is kept; each token acts as a service user holding one role.
ALTER TABLE users ADD COLUMN IF NOT EXISTS is_service boolean NOT NULL DEFAULT false;
CREATE TABLE api_tokens (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  name text NOT NULL,
  token_hash text NOT NULL UNIQUE,
  token_prefix text NOT NULL,
  role_key text NOT NULL,
  service_user_id uuid NOT NULL REFERENCES users(id),
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz,
  last_used_at timestamptz,
  use_count bigint NOT NULL DEFAULT 0,
  revoked_at timestamptz,
  revoked_by uuid
);
SELECT enable_tenant_rls('api_tokens');

-- DSH-05: reports sent by email on a schedule
CREATE TABLE scheduled_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  name text NOT NULL,
  report_key text NOT NULL,
  frequency text NOT NULL DEFAULT 'daily' CHECK (frequency IN ('daily', 'weekdays', 'weekly', 'monthly')),
  send_time text NOT NULL DEFAULT '18:00' CHECK (send_time ~ '^\d{2}:\d{2}$'),
  weekday int CHECK (weekday BETWEEN 0 AND 6),            -- 0 = Sunday, for weekly
  day_of_month int CHECK (day_of_month BETWEEN 1 AND 28), -- for monthly
  recipient_user_ids jsonb NOT NULL DEFAULT '[]',
  recipient_emails jsonb NOT NULL DEFAULT '[]',
  active boolean NOT NULL DEFAULT true,
  next_run_at timestamptz,
  last_run_at timestamptz,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX scheduled_reports_due_idx ON scheduled_reports (next_run_at) WHERE active;
SELECT enable_tenant_rls('scheduled_reports');

CREATE TABLE scheduled_report_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  schedule_id uuid NOT NULL REFERENCES scheduled_reports(id) ON DELETE CASCADE,
  ran_at timestamptz NOT NULL DEFAULT now(),
  trigger text NOT NULL DEFAULT 'schedule' CHECK (trigger IN ('schedule', 'manual')),
  status text NOT NULL CHECK (status IN ('sent', 'failed', 'no_recipients')),
  recipients int NOT NULL DEFAULT 0,
  subject text,
  summary text,
  error text,
  run_by uuid
);
CREATE INDEX scheduled_report_runs_idx ON scheduled_report_runs (schedule_id, ran_at DESC);
SELECT enable_tenant_rls('scheduled_report_runs');
