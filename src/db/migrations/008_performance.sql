-- Performance management (M-PRF): KPI library, targets per period, manual actuals, alerts.

CREATE TABLE kpi_definitions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  key text NOT NULL,
  name text NOT NULL,
  description text,
  unit text NOT NULL CHECK (unit IN ('count', 'kobo', 'percent', 'minutes', 'hours', 'score')),
  direction text NOT NULL DEFAULT 'higher_better' CHECK (direction IN ('higher_better', 'lower_better')),
  kind text NOT NULL DEFAULT 'cumulative' CHECK (kind IN ('cumulative', 'rate', 'snapshot')),   -- cumulative: judged against pace through the period
  provider text,                                           -- where the actual comes from; null = entered by hand
  green_pct int NOT NULL DEFAULT 100 CHECK (green_pct > 0),
  amber_pct int NOT NULL DEFAULT 80 CHECK (amber_pct > 0),
  active boolean NOT NULL DEFAULT true,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, key),
  CHECK (amber_pct <= green_pct)
);
SELECT enable_tenant_rls('kpi_definitions');

-- Which KPIs belong to which role ('*' = everyone), with a weight and an optional default target
CREATE TABLE kpi_assignments (
  kpi_id uuid NOT NULL REFERENCES kpi_definitions(id) ON DELETE CASCADE,
  role_key text NOT NULL,
  company_id uuid NOT NULL REFERENCES companies(id),
  weight int NOT NULL DEFAULT 1 CHECK (weight > 0 AND weight <= 10),
  default_target numeric,
  PRIMARY KEY (kpi_id, role_key)
);
SELECT enable_tenant_rls('kpi_assignments');

CREATE TABLE kpi_targets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  kpi_id uuid NOT NULL REFERENCES kpi_definitions(id),
  user_id uuid REFERENCES users(id),
  department_id uuid REFERENCES departments(id),
  period text NOT NULL CHECK (period ~ '^\d{4}-(0[1-9]|1[0-2]|Q[1-4])$'),
  target_value numeric NOT NULL CHECK (target_value >= 0),
  set_by uuid REFERENCES users(id),
  set_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((user_id IS NULL) <> (department_id IS NULL))
);
CREATE UNIQUE INDEX kpi_targets_user_key ON kpi_targets (kpi_id, user_id, period) WHERE user_id IS NOT NULL;
CREATE UNIQUE INDEX kpi_targets_dept_key ON kpi_targets (kpi_id, department_id, period) WHERE department_id IS NOT NULL;
SELECT enable_tenant_rls('kpi_targets');

CREATE TABLE kpi_manual_actuals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  kpi_id uuid NOT NULL REFERENCES kpi_definitions(id),
  user_id uuid NOT NULL REFERENCES users(id),
  period text NOT NULL CHECK (period ~ '^\d{4}-(0[1-9]|1[0-2]|Q[1-4])$'),
  value numeric NOT NULL,
  note text,
  entered_by uuid REFERENCES users(id),
  entered_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (kpi_id, user_id, period)
);
SELECT enable_tenant_rls('kpi_manual_actuals');

CREATE TABLE performance_alerts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  user_id uuid NOT NULL REFERENCES users(id),
  kind text NOT NULL CHECK (kind IN ('underperformance', 'missed_deadlines')),
  kpi_id uuid REFERENCES kpi_definitions(id),
  period text NOT NULL,                                    -- a month, or an ISO week for missed deadlines
  detail jsonb NOT NULL DEFAULT '{}',
  notified_user_id uuid REFERENCES users(id),
  acknowledged_at timestamptz,
  acknowledged_by uuid REFERENCES users(id),
  note text,
  created_at timestamptz NOT NULL DEFAULT now()
);
-- One alert per person, kind, KPI and period, however often the check runs
CREATE UNIQUE INDEX performance_alerts_once ON performance_alerts (user_id, kind, period, (coalesce(kpi_id::text, '')));
CREATE INDEX performance_alerts_user_idx ON performance_alerts (company_id, user_id, created_at DESC);
SELECT enable_tenant_rls('performance_alerts');
