-- Marketing: campaigns, spend, tracking links with clicks, content calendar, saved audiences and broadcasts. Leads carry the campaign (and link) they came from,
-- so sales and revenue can be traced back to the campaign that produced them.
CREATE TABLE mkt_campaigns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  code text NOT NULL,                                   -- short code that leads carry (website forms, links, imports): ACH-NOV26
  name text NOT NULL,
  objective text NOT NULL DEFAULT 'leads' CHECK (objective IN ('leads', 'sales', 'awareness', 'events', 'retention', 'recruitment')),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'planned', 'active', 'paused', 'completed', 'cancelled')),
  start_date date,
  end_date date,
  budget_kobo bigint NOT NULL DEFAULT 0 CHECK (budget_kobo >= 0),
  goal_leads int CHECK (goal_leads IS NULL OR goal_leads >= 0),
  goal_sales_kobo bigint CHECK (goal_sales_kobo IS NULL OR goal_sales_kobo >= 0),
  estate_id uuid REFERENCES estates(id),
  owner_id uuid REFERENCES users(id),
  audience text,
  landing_url text,
  description text,
  tags text[] NOT NULL DEFAULT '{}',
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz,
  UNIQUE (company_id, code)
);
CREATE INDEX mkt_campaigns_status_idx ON mkt_campaigns (company_id, status);
SELECT enable_tenant_rls('mkt_campaigns');

CREATE TABLE mkt_spend (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  campaign_id uuid NOT NULL REFERENCES mkt_campaigns(id) ON DELETE CASCADE,
  spend_date date NOT NULL,
  channel text NOT NULL,
  vendor text,
  description text,
  amount_kobo bigint NOT NULL CHECK (amount_kobo > 0),
  reference text,                                       -- invoice, receipt or requisition number
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX mkt_spend_campaign_idx ON mkt_spend (company_id, campaign_id, spend_date);
SELECT enable_tenant_rls('mkt_spend');

CREATE TABLE mkt_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  campaign_id uuid NOT NULL REFERENCES mkt_campaigns(id) ON DELETE CASCADE,
  code text NOT NULL UNIQUE,                            -- public: <address>/m/<code>
  name text NOT NULL,
  channel text NOT NULL,
  destination_url text NOT NULL,
  utm_source text,
  utm_medium text,
  utm_content text,
  active boolean NOT NULL DEFAULT true,
  clicks int NOT NULL DEFAULT 0,
  last_click_at timestamptz,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX mkt_links_campaign_idx ON mkt_links (company_id, campaign_id);
SELECT enable_tenant_rls('mkt_links');

CREATE TABLE mkt_link_clicks (
  id bigserial PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id),
  link_id uuid NOT NULL REFERENCES mkt_links(id) ON DELETE CASCADE,
  at timestamptz NOT NULL DEFAULT now(),
  referrer text,
  device text
);
CREATE INDEX mkt_link_clicks_idx ON mkt_link_clicks (link_id, at);
SELECT enable_tenant_rls('mkt_link_clicks');

CREATE TABLE mkt_content (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  campaign_id uuid REFERENCES mkt_campaigns(id) ON DELETE SET NULL,
  title text NOT NULL,
  type text NOT NULL DEFAULT 'post' CHECK (type IN ('post', 'reel', 'video', 'email', 'sms', 'whatsapp', 'flyer', 'billboard', 'radio', 'blog', 'event', 'other')),
  channel text,
  status text NOT NULL DEFAULT 'idea' CHECK (status IN ('idea', 'drafting', 'review', 'approved', 'scheduled', 'published', 'cancelled')),
  scheduled_for date,
  owner_id uuid REFERENCES users(id),
  url text,
  body text,
  notes text,
  published_at timestamptz,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX mkt_content_idx ON mkt_content (company_id, scheduled_for, status);
SELECT enable_tenant_rls('mkt_content');

CREATE TABLE mkt_audiences (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  name text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('leads', 'clients')),
  filters jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
SELECT enable_tenant_rls('mkt_audiences');

CREATE TABLE mkt_broadcasts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  campaign_id uuid REFERENCES mkt_campaigns(id) ON DELETE SET NULL,
  audience_id uuid REFERENCES mkt_audiences(id) ON DELETE SET NULL,
  name text NOT NULL,
  channel text NOT NULL CHECK (channel IN ('email', 'sms')),
  subject text,
  body text NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'sent')),
  recipients int NOT NULL DEFAULT 0,
  queued int NOT NULL DEFAULT 0,
  skipped int NOT NULL DEFAULT 0,
  sent_at timestamptz,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
SELECT enable_tenant_rls('mkt_broadcasts');

ALTER TABLE leads ADD COLUMN campaign_id uuid REFERENCES mkt_campaigns(id) ON DELETE SET NULL;
ALTER TABLE leads ADD COLUMN link_id uuid REFERENCES mkt_links(id) ON DELETE SET NULL;
ALTER TABLE leads ADD COLUMN utm jsonb;
CREATE INDEX leads_campaign_idx ON leads (company_id, campaign_id);
