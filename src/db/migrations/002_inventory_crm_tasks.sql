-- Property inventory (M-INV), Sales & CRM (M-CRM), Tasks (M-OPS core)

CREATE TABLE estates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  code text NOT NULL,
  name text NOT NULL,
  location text,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'closed')),
  tripay_estate_ref text,                     -- prices and plan templates are owned by Tri-Pay
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, code)
);
SELECT enable_tenant_rls('estates');

CREATE TABLE phases_blocks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  estate_id uuid NOT NULL REFERENCES estates(id),
  name text NOT NULL,
  UNIQUE (estate_id, name)
);
SELECT enable_tenant_rls('phases_blocks');

CREATE TABLE plots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  estate_id uuid NOT NULL REFERENCES estates(id),
  block_id uuid REFERENCES phases_blocks(id),
  plot_number text NOT NULL,
  survey_number text,
  size_sqm numeric(12, 2) NOT NULL CHECK (size_sqm > 0),
  title_type text,
  property_type text NOT NULL DEFAULT 'land',
  price_kobo bigint NOT NULL CHECK (price_kobo >= 0),
  status text NOT NULL DEFAULT 'available'
    CHECK (status IN ('available', 'reserved', 'allocated', 'fully_paid', 'documented', 'withheld', 'revoked')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (estate_id, plot_number)
);
CREATE INDEX plots_status_idx ON plots (company_id, estate_id, status);
SELECT enable_tenant_rls('plots');

CREATE TABLE plot_status_history (
  id bigserial PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id),
  plot_id uuid NOT NULL REFERENCES plots(id),
  from_status text,
  to_status text NOT NULL,
  reason text,
  actor_id uuid,
  at timestamptz NOT NULL DEFAULT now()
);
SELECT enable_tenant_rls('plot_status_history', 'company_id', 'SELECT, INSERT');

CREATE TABLE pipeline_stages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  key text NOT NULL,
  name text NOT NULL,
  position int NOT NULL,
  is_won boolean NOT NULL DEFAULT false,
  is_lost boolean NOT NULL DEFAULT false,
  UNIQUE (company_id, key)
);
SELECT enable_tenant_rls('pipeline_stages');

CREATE TABLE clients (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  name text NOT NULL,
  phone text,
  phone_norm text,
  email text,
  assigned_officer_id uuid REFERENCES users(id),
  kyc jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX clients_phone_key ON clients (company_id, phone_norm) WHERE phone_norm IS NOT NULL;
SELECT enable_tenant_rls('clients');

CREATE TABLE leads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  name text NOT NULL,
  phone text,
  phone_norm text,
  email text,
  email_norm text,
  source text NOT NULL DEFAULT 'manual',
  campaign text,
  budget_kobo bigint,
  property_interest text,
  stage_key text NOT NULL DEFAULT 'new',
  assigned_to uuid REFERENCES users(id),
  realtor_ref text,                           -- Tri-Pay realtor id for realtor-submitted leads
  protection_until timestamptz,
  lost_reason text,
  next_followup_at timestamptz,
  duplicate_of uuid REFERENCES leads(id),
  client_id uuid REFERENCES clients(id),
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  last_activity_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX leads_phone_idx ON leads (company_id, phone_norm);
CREATE INDEX leads_email_idx ON leads (company_id, email_norm);
CREATE INDEX leads_assigned_idx ON leads (company_id, assigned_to, stage_key);
SELECT enable_tenant_rls('leads');

CREATE TABLE lead_stage_history (
  id bigserial PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id),
  lead_id uuid NOT NULL REFERENCES leads(id),
  from_stage text,
  to_stage text NOT NULL,
  reason text,
  actor_id uuid,
  at timestamptz NOT NULL DEFAULT now()
);
SELECT enable_tenant_rls('lead_stage_history', 'company_id', 'SELECT, INSERT');

CREATE TABLE interactions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  lead_id uuid REFERENCES leads(id),
  client_id uuid REFERENCES clients(id),
  type text NOT NULL CHECK (type IN ('call', 'visit', 'email', 'whatsapp', 'note', 'inspection')),
  summary text NOT NULL,
  actor_id uuid,
  at timestamptz NOT NULL DEFAULT now()
);
SELECT enable_tenant_rls('interactions');

CREATE TABLE reservations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  plot_id uuid NOT NULL REFERENCES plots(id),
  lead_id uuid REFERENCES leads(id),
  client_id uuid REFERENCES clients(id),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'converted', 'expired', 'released')),
  deposit_confirmed boolean NOT NULL DEFAULT false,
  expires_at timestamptz NOT NULL,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
-- INV-04: a plot can have only one active hold
CREATE UNIQUE INDEX reservations_one_active ON reservations (plot_id) WHERE status = 'active';
SELECT enable_tenant_rls('reservations');

CREATE TABLE sales (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  sale_no text NOT NULL,
  client_id uuid NOT NULL REFERENCES clients(id),
  plot_id uuid NOT NULL REFERENCES plots(id),
  lead_id uuid REFERENCES leads(id),
  plan_ref text,                              -- Tri-Pay payment-plan template reference
  plan_name text,
  price_kobo bigint NOT NULL CHECK (price_kobo >= 0),    -- snapshot: old sales keep their original price
  deposit_kobo bigint NOT NULL DEFAULT 0,
  paid_kobo bigint NOT NULL DEFAULT 0,
  realtor_ref text,
  officer_id uuid REFERENCES users(id),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'completed', 'cancelled', 'revoked')),
  tripay_ref text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, sale_no)
);
-- INV-04: a plot can belong to only one active sale
CREATE UNIQUE INDEX sales_one_live_per_plot ON sales (plot_id) WHERE status IN ('active', 'completed');
CREATE INDEX sales_client_idx ON sales (company_id, client_id);
SELECT enable_tenant_rls('sales');

CREATE TABLE tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  title text NOT NULL,
  description text,
  assignee_id uuid REFERENCES users(id),
  created_by uuid REFERENCES users(id),
  due_at timestamptz,
  priority text NOT NULL DEFAULT 'normal' CHECK (priority IN ('low', 'normal', 'high', 'urgent')),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'done', 'cancelled')),
  linked_type text,
  linked_id text,
  escalation_level int NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);
CREATE INDEX tasks_assignee_idx ON tasks (company_id, assignee_id, status);
CREATE INDEX tasks_link_idx ON tasks (company_id, linked_type, linked_id);
SELECT enable_tenant_rls('tasks');
