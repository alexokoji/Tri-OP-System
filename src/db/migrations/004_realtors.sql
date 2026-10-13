-- Realtor recruitment and network (M-RLT). Realtors have no Tri-OP login; once inducted their portal,
-- level and commissions live in Tri-Pay.

CREATE TABLE consultant_campaigns (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  kind text NOT NULL CHECK (kind IN ('consultant', 'brand')),   -- brand = Triconna's own ads; earns nobody
  name text NOT NULL,
  consultant_name text,
  consultant_contact text,                                       -- email or phone, for notices
  platform text,
  starts_on date,
  ends_on date,
  budget_kobo bigint NOT NULL DEFAULT 0 CHECK (budget_kobo >= 0),
  slug text NOT NULL UNIQUE,                                     -- the campaign's own Form A link
  active boolean NOT NULL DEFAULT true,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (kind = 'brand' OR consultant_name IS NOT NULL)
);
SELECT enable_tenant_rls('consultant_campaigns');

CREATE TABLE realtors (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  name text NOT NULL,
  phone text,
  phone_norm text NOT NULL,
  email text,
  stage text NOT NULL DEFAULT 'entry_registered'
    CHECK (stage IN ('entry_registered', 'onboarding', 'ready_for_induction', 'inducted', 'maverick', 'inactive', 'exited')),
  stage_before_inactive text,
  onboarding_batch text,
  upline_id uuid REFERENCES realtors(id),
  how_heard text,                                                -- asked for marketing reports only; never decides the source
  -- Source attribution: decided by the link or code, locked once saved
  source text NOT NULL CHECK (source IN ('referral', 'consultant_campaign', 'triconna_ads', 'walk_in', 'organic')),
  source_realtor_id uuid REFERENCES realtors(id),
  source_campaign_id uuid REFERENCES consultant_campaigns(id),
  source_staff_id uuid REFERENCES users(id),
  referral_earner_type text NOT NULL DEFAULT 'none' CHECK (referral_earner_type IN ('associate', 'consultant', 'none')),
  referral_earner_realtor_id uuid REFERENCES realtors(id),
  referral_earner_campaign_id uuid REFERENCES consultant_campaigns(id),
  source_locked_at timestamptz NOT NULL DEFAULT now(),
  -- Tri-Pay side
  induction_requested_at timestamptz,
  inducted_at timestamptz,
  tripay_realtor_ref text,
  referral_code text,
  last_activity_at timestamptz NOT NULL DEFAULT now(),
  stage_changed_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX realtors_phone_key ON realtors (company_id, phone_norm);
CREATE UNIQUE INDEX realtors_referral_code_key ON realtors (referral_code) WHERE referral_code IS NOT NULL;
CREATE UNIQUE INDEX realtors_tripay_ref_key ON realtors (company_id, tripay_realtor_ref) WHERE tripay_realtor_ref IS NOT NULL;
CREATE INDEX realtors_stage_idx ON realtors (company_id, stage);
SELECT enable_tenant_rls('realtors');

-- The source never drifts: it can only change inside an approved correction (which sets app.source_correction).
CREATE OR REPLACE FUNCTION realtors_source_lock() RETURNS trigger AS $$
BEGIN
  IF (NEW.source, NEW.source_realtor_id, NEW.source_campaign_id, NEW.source_staff_id,
      NEW.referral_earner_type, NEW.referral_earner_realtor_id, NEW.referral_earner_campaign_id)
     IS DISTINCT FROM
     (OLD.source, OLD.source_realtor_id, OLD.source_campaign_id, OLD.source_staff_id,
      OLD.referral_earner_type, OLD.referral_earner_realtor_id, OLD.referral_earner_campaign_id)
     AND coalesce(current_setting('app.source_correction', true), '') <> 'on' THEN
    RAISE EXCEPTION 'realtor source is locked once saved; request a correction' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER realtors_source_lock BEFORE UPDATE ON realtors FOR EACH ROW EXECUTE FUNCTION realtors_source_lock();

CREATE TABLE realtor_stage_history (
  id bigserial PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id),
  realtor_id uuid NOT NULL REFERENCES realtors(id),
  from_stage text,
  to_stage text NOT NULL,
  reason text,
  actor_id uuid,
  at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX realtor_stage_history_idx ON realtor_stage_history (realtor_id, id);
SELECT enable_tenant_rls('realtor_stage_history', 'company_id', 'SELECT, INSERT');

CREATE TABLE realtor_source_corrections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  realtor_id uuid NOT NULL REFERENCES realtors(id),
  before jsonb NOT NULL,
  after jsonb NOT NULL,
  reason text NOT NULL,
  approval_request_id uuid,
  at timestamptz NOT NULL DEFAULT now()
);
SELECT enable_tenant_rls('realtor_source_corrections', 'company_id', 'SELECT, INSERT');

CREATE TABLE onboarding_items (
  realtor_id uuid NOT NULL REFERENCES realtors(id) ON DELETE CASCADE,
  company_id uuid NOT NULL REFERENCES companies(id),
  item_key text NOT NULL,
  done_on date,
  done_by uuid,
  note text,
  PRIMARY KEY (realtor_id, item_key)
);
SELECT enable_tenant_rls('onboarding_items');

CREATE TABLE realtor_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  kind text NOT NULL CHECK (kind IN ('onboarding_session', 'cbt', 'site_tour')),
  title text NOT NULL,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz,
  location text,
  batch text,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX realtor_events_start_idx ON realtor_events (company_id, starts_at);
SELECT enable_tenant_rls('realtor_events');

CREATE TABLE realtor_event_invites (
  event_id uuid NOT NULL REFERENCES realtor_events(id) ON DELETE CASCADE,
  realtor_id uuid NOT NULL REFERENCES realtors(id) ON DELETE CASCADE,
  company_id uuid NOT NULL REFERENCES companies(id),
  status text NOT NULL DEFAULT 'invited' CHECK (status IN ('invited', 'attended', 'absent')),
  reminded_at timestamptz,
  PRIMARY KEY (event_id, realtor_id)
);
SELECT enable_tenant_rls('realtor_event_invites');

-- Messages to people who have no login (realtors, consultants). A provider adapter delivers 'queued' rows.
CREATE TABLE outbound_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  channel text NOT NULL CHECK (channel IN ('sms', 'email', 'whatsapp')),
  to_address text NOT NULL,
  subject text,
  body text NOT NULL,
  status text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sent', 'failed')),
  related_type text,
  related_id text,
  realtor_id uuid REFERENCES realtors(id),
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz
);
CREATE INDEX outbound_messages_realtor_idx ON outbound_messages (realtor_id, created_at DESC);
SELECT enable_tenant_rls('outbound_messages');
