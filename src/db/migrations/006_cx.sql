-- Customer experience (M-CX): tickets, SLA, surveys, client milestone notices.

ALTER TABLE outbound_messages ADD COLUMN client_id uuid REFERENCES clients(id);
ALTER TABLE outbound_messages ADD COLUMN ticket_id uuid;

CREATE TABLE ticket_categories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  key text NOT NULL,
  name text NOT NULL,
  default_priority text NOT NULL DEFAULT 'normal' CHECK (default_priority IN ('low', 'normal', 'high', 'urgent')),
  owner_role text,                                          -- who works tickets of this kind by default
  active boolean NOT NULL DEFAULT true,
  UNIQUE (company_id, key)
);
SELECT enable_tenant_rls('ticket_categories');

CREATE TABLE sla_policies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  priority text NOT NULL CHECK (priority IN ('low', 'normal', 'high', 'urgent')),
  first_response_minutes int NOT NULL CHECK (first_response_minutes > 0),
  resolution_minutes int NOT NULL CHECK (resolution_minutes > 0),
  business_hours boolean NOT NULL DEFAULT true,
  UNIQUE (company_id, priority)
);
SELECT enable_tenant_rls('sla_policies');

CREATE TABLE tickets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  ticket_no text NOT NULL,
  channel text NOT NULL CHECK (channel IN ('email', 'phone', 'walk_in', 'tripay', 'web', 'internal')),
  subject text NOT NULL,
  description text,
  category_id uuid REFERENCES ticket_categories(id),
  priority text NOT NULL DEFAULT 'normal' CHECK (priority IN ('low', 'normal', 'high', 'urgent')),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'waiting_client', 'resolved', 'closed')),
  client_id uuid REFERENCES clients(id),
  sale_id uuid REFERENCES sales(id),
  plot_id uuid REFERENCES plots(id),
  requester_name text,
  requester_phone text,
  requester_email text,
  owner_id uuid REFERENCES users(id),
  first_response_due_at timestamptz,
  resolution_due_at timestamptz,
  first_responded_at timestamptz,
  resolved_at timestamptz,
  closed_at timestamptz,
  resolution text,
  paused_at timestamptz,                                    -- SLA clock stops while we wait for the client
  first_remaining_min int,
  resolution_remaining_min int,
  breached_first_response boolean NOT NULL DEFAULT false,
  breached_resolution boolean NOT NULL DEFAULT false,
  at_risk_notified_at timestamptz,
  escalation_level int NOT NULL DEFAULT 0,
  escalated_at timestamptz,
  external_ref text,                                        -- Tri-Pay ticket id
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, ticket_no)
);
CREATE UNIQUE INDEX tickets_external_key ON tickets (company_id, external_ref) WHERE external_ref IS NOT NULL;
CREATE INDEX tickets_status_idx ON tickets (company_id, status, priority);
CREATE INDEX tickets_owner_idx ON tickets (company_id, owner_id, status);
CREATE INDEX tickets_client_idx ON tickets (company_id, client_id);
CREATE INDEX tickets_plot_idx ON tickets (company_id, plot_id);
SELECT enable_tenant_rls('tickets');

CREATE TABLE ticket_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  ticket_id uuid NOT NULL REFERENCES tickets(id),
  direction text NOT NULL CHECK (direction IN ('inbound', 'outbound', 'note', 'system')),
  author_id uuid REFERENCES users(id),
  author_name text,
  body text NOT NULL,
  channel text,
  external_id text,                                         -- email Message-ID, for threading and de-duplication
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX ticket_messages_external_key ON ticket_messages (company_id, external_id) WHERE external_id IS NOT NULL;
CREATE INDEX ticket_messages_ticket_idx ON ticket_messages (ticket_id, created_at);
SELECT enable_tenant_rls('ticket_messages', 'company_id', 'SELECT, INSERT');

CREATE TABLE csat_responses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  ticket_id uuid NOT NULL UNIQUE REFERENCES tickets(id),
  token text NOT NULL UNIQUE,
  score smallint CHECK (score BETWEEN 1 AND 5),
  comment text,
  sent_at timestamptz NOT NULL DEFAULT now(),
  responded_at timestamptz
);
SELECT enable_tenant_rls('csat_responses', 'company_id', 'SELECT, INSERT');

CREATE TABLE nps_surveys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  client_id uuid NOT NULL REFERENCES clients(id),
  sale_id uuid NOT NULL REFERENCES sales(id),
  milestone text NOT NULL,
  token text NOT NULL UNIQUE,
  score smallint CHECK (score BETWEEN 0 AND 10),
  comment text,
  sent_at timestamptz NOT NULL DEFAULT now(),
  responded_at timestamptz,
  UNIQUE (sale_id, milestone)
);
SELECT enable_tenant_rls('nps_surveys', 'company_id', 'SELECT, INSERT');

CREATE TABLE client_notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  client_id uuid NOT NULL REFERENCES clients(id),
  sale_id uuid NOT NULL REFERENCES sales(id),
  milestone text NOT NULL,
  channels text[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (sale_id, milestone)
);
SELECT enable_tenant_rls('client_notifications');
