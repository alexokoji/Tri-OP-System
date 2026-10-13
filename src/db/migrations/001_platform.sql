-- Platform: tenancy, identity, RBAC, audit, approvals, numbering, outbox, notifications.
-- Money is bigint kobo. Every tenant table carries company_id and an RLS policy.

DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'triop_app') THEN
    CREATE ROLE triop_app NOLOGIN;
  END IF;
END $$;
DO $$ BEGIN
  EXECUTE format('GRANT triop_app TO %I', current_user);
EXCEPTION WHEN others THEN NULL;
END $$;

-- Enables tenant isolation on a table. Fails closed when app.company_id is unset.
CREATE OR REPLACE FUNCTION enable_tenant_rls(tbl regclass, key text DEFAULT 'company_id', grants text DEFAULT 'SELECT, INSERT, UPDATE, DELETE')
RETURNS void AS $$
BEGIN
  EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', tbl);
  EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %s', tbl);
  EXECUTE format(
    'CREATE POLICY tenant_isolation ON %s USING (%I = nullif(current_setting(''app.company_id'', true), '''')::uuid) WITH CHECK (%I = nullif(current_setting(''app.company_id'', true), '''')::uuid)',
    tbl, key, key);
  EXECUTE format('GRANT %s ON %s TO triop_app', grants, tbl);
  GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO triop_app;
END $$ LANGUAGE plpgsql;

CREATE OR REPLACE FUNCTION forbid_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = '42501';
END $$ LANGUAGE plpgsql;

CREATE TABLE companies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL UNIQUE,
  name text NOT NULL,
  base_currency text NOT NULL DEFAULT 'NGN',
  fy_start_month int NOT NULL DEFAULT 7 CHECK (fy_start_month BETWEEN 1 AND 12),
  settings jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);
SELECT enable_tenant_rls('companies', 'id', 'SELECT, UPDATE');

CREATE TABLE departments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  name text NOT NULL,
  parent_id uuid REFERENCES departments(id),
  head_user_id uuid,
  UNIQUE (company_id, name)
);
SELECT enable_tenant_rls('departments');

CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  email text NOT NULL,
  full_name text NOT NULL,
  phone text,
  password_hash text NOT NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled')),
  department_id uuid REFERENCES departments(id),
  line_manager_id uuid REFERENCES users(id),
  totp_secret text,
  totp_enabled boolean NOT NULL DEFAULT false,
  failed_logins int NOT NULL DEFAULT 0,
  locked_until timestamptz,
  expires_at timestamptz,               -- time-limited access (auditors)
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_email_key ON users (lower(email));
SELECT enable_tenant_rls('users');

CREATE TABLE roles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  key text NOT NULL,
  name text NOT NULL,
  description text,
  requires_mfa boolean NOT NULL DEFAULT false,
  group_wide boolean NOT NULL DEFAULT false,   -- may switch between companies
  is_system boolean NOT NULL DEFAULT false,
  UNIQUE (company_id, key)
);
SELECT enable_tenant_rls('roles');

CREATE TABLE role_permissions (
  role_id uuid NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  company_id uuid NOT NULL REFERENCES companies(id),
  module text NOT NULL,
  action text NOT NULL,
  scope text NOT NULL DEFAULT 'company' CHECK (scope IN ('own', 'team', 'department', 'company')),
  PRIMARY KEY (role_id, module, action)
);
SELECT enable_tenant_rls('role_permissions');

CREATE TABLE user_roles (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role_id uuid NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  company_id uuid NOT NULL REFERENCES companies(id),
  PRIMARY KEY (user_id, role_id)
);
SELECT enable_tenant_rls('user_roles');

-- Auth plumbing is system-only (no grant to the tenant role).
CREATE TABLE sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  company_id uuid NOT NULL,
  refresh_hash text NOT NULL UNIQUE,
  family_id uuid NOT NULL,
  device text,
  ip text,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE login_events (
  id bigserial PRIMARY KEY,
  user_id uuid,
  email text,
  success boolean NOT NULL,
  reason text,
  ip text,
  device text,
  at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE audit_log (
  id bigserial PRIMARY KEY,
  company_id uuid NOT NULL,
  actor_id uuid,
  action text NOT NULL,
  entity text NOT NULL,
  entity_id text,
  before jsonb,
  after jsonb,
  meta jsonb,
  at timestamptz NOT NULL DEFAULT now(),
  prev_hash text NOT NULL,
  hash text NOT NULL
);
CREATE INDEX audit_log_entity_idx ON audit_log (company_id, entity, entity_id);
CREATE INDEX audit_log_at_idx ON audit_log (company_id, at DESC);
CREATE TRIGGER audit_log_append_only BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();
SELECT enable_tenant_rls('audit_log', 'company_id', 'SELECT, INSERT');

-- Approvals engine
CREATE TABLE approval_chains (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  doc_type text NOT NULL,
  min_amount_kobo bigint NOT NULL DEFAULT 0,
  max_amount_kobo bigint,                       -- null = no upper bound
  steps jsonb NOT NULL,                         -- [{ "name": "...", "role": "finance_officer" }]
  active boolean NOT NULL DEFAULT true
);
SELECT enable_tenant_rls('approval_chains');

CREATE TABLE approval_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  doc_type text NOT NULL,
  doc_id text NOT NULL,
  title text NOT NULL,
  amount_kobo bigint NOT NULL DEFAULT 0,
  requested_by uuid NOT NULL REFERENCES users(id),
  steps jsonb NOT NULL,                         -- snapshot of the chain used
  current_step int NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'returned')),
  payload jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  decided_at timestamptz
);
CREATE INDEX approval_requests_status_idx ON approval_requests (company_id, status);
SELECT enable_tenant_rls('approval_requests');

CREATE TABLE approval_actions (
  id bigserial PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id),
  request_id uuid NOT NULL REFERENCES approval_requests(id),
  step int NOT NULL,
  actor_id uuid NOT NULL REFERENCES users(id),
  acted_for uuid REFERENCES users(id),          -- set when acting through a delegation
  decision text NOT NULL CHECK (decision IN ('approve', 'reject', 'return')),
  comment text,
  at timestamptz NOT NULL DEFAULT now()
);
SELECT enable_tenant_rls('approval_actions', 'company_id', 'SELECT, INSERT');

CREATE TABLE delegations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  delegator_id uuid NOT NULL REFERENCES users(id),
  delegate_id uuid NOT NULL REFERENCES users(id),
  from_date date NOT NULL,
  to_date date NOT NULL
);
SELECT enable_tenant_rls('delegations');

-- Gapless sequential numbering per company / key / financial year
CREATE TABLE numbering_sequences (
  company_id uuid NOT NULL REFERENCES companies(id),
  key text NOT NULL,
  fy int NOT NULL,
  prefix text NOT NULL DEFAULT '',
  pad int NOT NULL DEFAULT 5,
  next_value bigint NOT NULL DEFAULT 1,
  PRIMARY KEY (company_id, key, fy)
);
SELECT enable_tenant_rls('numbering_sequences');

-- Transactional outbox (relayed to Tri-Pay and other integrations) and inbound webhook ledger
CREATE TABLE outbox (
  id bigserial PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id),
  topic text NOT NULL,
  payload jsonb NOT NULL,
  idempotency_key text NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'failed')),
  attempts int NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz
);
CREATE INDEX outbox_pending_idx ON outbox (status, next_attempt_at);
SELECT enable_tenant_rls('outbox', 'company_id', 'SELECT, INSERT');

CREATE TABLE inbound_events (
  id bigserial PRIMARY KEY,
  source text NOT NULL,
  event_id text NOT NULL,
  type text NOT NULL,
  company_id uuid,
  payload jsonb NOT NULL,
  status text NOT NULL DEFAULT 'received' CHECK (status IN ('received', 'processed', 'failed')),
  error text,
  received_at timestamptz NOT NULL DEFAULT now(),
  processed_at timestamptz,
  UNIQUE (source, event_id)
);

SELECT enable_tenant_rls('inbound_events', 'company_id', 'SELECT');

CREATE TABLE notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  user_id uuid NOT NULL REFERENCES users(id),
  type text NOT NULL,
  title text NOT NULL,
  body text,
  link jsonb,
  critical boolean NOT NULL DEFAULT false,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX notifications_user_idx ON notifications (user_id, read_at, created_at DESC);
SELECT enable_tenant_rls('notifications');
