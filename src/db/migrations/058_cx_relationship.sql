-- Customer experience: the relationship side (follow-up, feedback and prevention) on top of the service desk.
-- Clients get a payment status, HNI and diaspora/local tags and a last contact date; the interaction log grows to cover wellness visits and
-- follow-ups; CSAT and NPS carry a reason and a theme; reviews, property changes and the documentation tracker get their own records.

-- ---------- tickets: WhatsApp as a channel, enquiry or complaint, and what a complaint is about ----------
ALTER TABLE tickets DROP CONSTRAINT IF EXISTS tickets_channel_check;
ALTER TABLE tickets ADD CONSTRAINT tickets_channel_check CHECK (channel IN ('email', 'phone', 'walk_in', 'tripay', 'web', 'internal', 'whatsapp'));
ALTER TABLE tickets ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'enquiry' CHECK (kind IN ('enquiry', 'complaint'));
ALTER TABLE tickets ADD COLUMN IF NOT EXISTS complaint_type text;
UPDATE tickets SET kind = 'complaint' WHERE category_id IN (SELECT id FROM ticket_categories WHERE key = 'complaint');
CREATE INDEX IF NOT EXISTS tickets_kind_idx ON tickets (company_id, kind, complaint_type);

-- ---------- clients ----------
ALTER TABLE clients ADD COLUMN IF NOT EXISTS payment_status text CHECK (payment_status IN ('active_installment', 'completed', 'defaulting'));
ALTER TABLE clients ADD COLUMN IF NOT EXISTS hni boolean NOT NULL DEFAULT false;
ALTER TABLE clients ADD COLUMN IF NOT EXISTS residency text CHECK (residency IN ('diaspora', 'local'));
ALTER TABLE clients ADD COLUMN IF NOT EXISTS last_contact_at timestamptz;
ALTER TABLE clients ADD COLUMN IF NOT EXISTS product_interest text[] NOT NULL DEFAULT '{}';
-- what the client list said about the payment plan, kept to be checked against the Tri-Pay schedule
ALTER TABLE clients ADD COLUMN IF NOT EXISTS import_plan text;
ALTER TABLE clients ADD COLUMN IF NOT EXISTS import_next_due date;
ALTER TABLE clients ADD COLUMN IF NOT EXISTS import_balance_kobo bigint;
ALTER TABLE clients ADD COLUMN IF NOT EXISTS import_plot text;
ALTER TABLE clients ADD COLUMN IF NOT EXISTS imported_at timestamptz;
CREATE INDEX IF NOT EXISTS clients_payment_status_idx ON clients (company_id, payment_status) WHERE deleted_at IS NULL;

-- ---------- the interaction log ----------
ALTER TABLE interactions DROP CONSTRAINT IF EXISTS interactions_type_check;
ALTER TABLE interactions ADD CONSTRAINT interactions_type_check CHECK (type IN ('call', 'sms', 'visit', 'email', 'whatsapp', 'note', 'inspection', 'appointment', 'wellness_visit'));
ALTER TABLE interactions ADD COLUMN IF NOT EXISTS wellness_status text CHECK (wellness_status IN ('booked', 'completed', 'video_checkin', 'declined'));
ALTER TABLE interactions ADD COLUMN IF NOT EXISTS product_interest text;
ALTER TABLE interactions ADD COLUMN IF NOT EXISTS promise_date date;
ALTER TABLE interactions ADD COLUMN IF NOT EXISTS follow_up_kind text CHECK (follow_up_kind IN ('payment', 'pickup', 'other'));
ALTER TABLE interactions ADD COLUMN IF NOT EXISTS follow_up_status text CHECK (follow_up_status IN ('notified', 'resolved'));
ALTER TABLE interactions ADD COLUMN IF NOT EXISTS follow_up_resolved_at timestamptz;
ALTER TABLE interactions ADD COLUMN IF NOT EXISTS themes text[] NOT NULL DEFAULT '{}';
CREATE INDEX IF NOT EXISTS interactions_client_idx ON interactions (company_id, client_id, at DESC);
CREATE INDEX IF NOT EXISTS interactions_follow_up_idx ON interactions (company_id, follow_up_status) WHERE follow_up_status = 'notified';

-- ---------- CSAT and NPS: how it was collected, why, and a theme ----------
ALTER TABLE csat_responses ALTER COLUMN ticket_id DROP NOT NULL;
ALTER TABLE csat_responses ADD COLUMN IF NOT EXISTS client_id uuid REFERENCES clients(id);
ALTER TABLE csat_responses ADD COLUMN IF NOT EXISTS collected_via text CHECK (collected_via IN ('link', 'in_person', 'whatsapp', 'call'));
ALTER TABLE csat_responses ADD COLUMN IF NOT EXISTS why text;
ALTER TABLE csat_responses ADD COLUMN IF NOT EXISTS theme text;
ALTER TABLE csat_responses ADD COLUMN IF NOT EXISTS entered_by uuid;
ALTER TABLE nps_surveys ADD COLUMN IF NOT EXISTS collected_via text CHECK (collected_via IN ('link', 'in_person', 'whatsapp', 'call'));
ALTER TABLE nps_surveys ADD COLUMN IF NOT EXISTS why text;
ALTER TABLE nps_surveys ADD COLUMN IF NOT EXISTS theme text;
ALTER TABLE nps_surveys ADD COLUMN IF NOT EXISTS entered_by uuid;

-- ---------- reviews: a public or video testimonial, not a satisfaction score ----------
CREATE TABLE client_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  client_id uuid NOT NULL REFERENCES clients(id),
  left_review text NOT NULL CHECK (left_review IN ('yes', 'no', 'declined')),
  review_type text CHECK (review_type IN ('google', 'video')),
  review_date date,
  note text,
  recorded_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (left_review <> 'yes' OR review_type IS NOT NULL)
);
CREATE INDEX client_reviews_client_idx ON client_reviews (company_id, client_id, created_at DESC);
SELECT enable_tenant_rls('client_reviews');

-- ---------- property changes: any change to a client's plot or record, and whether the client was told ----------
CREATE TABLE property_changes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  client_id uuid NOT NULL REFERENCES clients(id),
  sale_id uuid REFERENCES sales(id),
  plot_id uuid REFERENCES plots(id),
  source text NOT NULL DEFAULT 'manual' CHECK (source IN ('plot', 'client', 'sale', 'manual')),
  what text NOT NULL,
  changed_at timestamptz NOT NULL DEFAULT now(),
  changed_by uuid REFERENCES users(id),
  informed_at timestamptz,
  informed_channel text CHECK (informed_channel IN ('call', 'whatsapp', 'email', 'sms', 'visit', 'letter')),
  informed_by uuid REFERENCES users(id),
  informed_note text
);
CREATE INDEX property_changes_client_idx ON property_changes (company_id, client_id, changed_at DESC);
CREATE INDEX property_changes_open_idx ON property_changes (company_id, informed_at) WHERE informed_at IS NULL;
SELECT enable_tenant_rls('property_changes');

-- ---------- the documentation tracker: a client who has paid in full is owed their documents within two weeks ----------
CREATE TABLE documentation_cases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  sale_id uuid NOT NULL REFERENCES sales(id),
  client_id uuid NOT NULL REFERENCES clients(id),
  plot_id uuid REFERENCES plots(id),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'in_progress', 'ready', 'collected')),
  opened_at timestamptz NOT NULL DEFAULT now(),
  deadline_at timestamptz NOT NULL,
  started_at timestamptz,
  started_by uuid REFERENCES users(id),
  ready_at timestamptz,
  collected_at timestamptz,
  client_update_at timestamptz,
  week_alert_at timestamptz,
  overdue_alert_at timestamptz,
  notes text,
  UNIQUE (sale_id)
);
CREATE INDEX documentation_cases_status_idx ON documentation_cases (company_id, status, deadline_at);
SELECT enable_tenant_rls('documentation_cases');

-- ---------- alerts to CX, sent once each ----------
CREATE TABLE cx_alert_log (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  alert_key text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, alert_key)
);
SELECT enable_tenant_rls('cx_alert_log');
