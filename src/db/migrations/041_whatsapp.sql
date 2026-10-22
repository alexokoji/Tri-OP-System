-- Channels area: WhatsApp Business (CRM-05, RLT-07, PLT-02, Brief 8.2). Messages go out through the existing outbound_messages queue
-- (channel 'whatsapp'); this migration adds approved templates, what people send back, who has opted out, and the per-user choice.

-- Message templates. WhatsApp only lets a business start a conversation with a template the provider has approved; free text is allowed
-- only within 24 hours of the person's last reply. The body uses named merge fields such as {{name}}; they are numbered for the provider.
CREATE TABLE whatsapp_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  name text NOT NULL CHECK (name ~ '^[a-z0-9_]{1,100}$'),               -- the provider's template name
  title text NOT NULL,                                                   -- what staff see in a picker
  language text NOT NULL DEFAULT 'en',
  category text NOT NULL DEFAULT 'utility' CHECK (category IN ('utility', 'marketing', 'authentication')),
  body text NOT NULL CHECK (char_length(body) BETWEEN 1 AND 1024),
  params jsonb NOT NULL DEFAULT '[]',                                    -- merge field names in order of first use
  examples jsonb NOT NULL DEFAULT '{}',                                  -- sample value per merge field (the provider asks for them)
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'pending', 'approved', 'rejected', 'paused', 'disabled')),
  provider text,
  provider_template_id text,                                             -- Meta template id, or the Twilio content SID
  rejection_reason text,
  submitted_at timestamptz,
  decided_at timestamptz,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, name, language)
);
SELECT enable_tenant_rls('whatsapp_templates');

-- What people send us. The company is worked out from who wrote; a reply nobody can be matched to is kept as 'unmatched'.
CREATE TABLE whatsapp_inbound (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  from_address text NOT NULL,                                            -- E.164
  to_address text,
  profile_name text,
  kind text NOT NULL DEFAULT 'text',
  body text NOT NULL DEFAULT '',
  media jsonb NOT NULL DEFAULT '[]',
  provider text NOT NULL,
  provider_message_id text,
  subject_type text CHECK (subject_type IN ('client', 'realtor', 'user')),
  subject_id uuid,
  handled text NOT NULL DEFAULT 'logged' CHECK (handled IN ('logged', 'opt_out', 'opt_in', 'unmatched')),
  interaction_id uuid,
  received_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, provider, provider_message_id)
);
CREATE INDEX whatsapp_inbound_subject_idx ON whatsapp_inbound (subject_type, subject_id, received_at DESC);
CREATE INDEX whatsapp_inbound_from_idx ON whatsapp_inbound (company_id, from_address, received_at DESC);
SELECT enable_tenant_rls('whatsapp_inbound');

-- People who must not be messaged on WhatsApp: they wrote STOP, a user recorded it, or the number is not on WhatsApp.
CREATE TABLE whatsapp_optouts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  address text NOT NULL,
  reason text NOT NULL CHECK (reason IN ('stop', 'manual', 'undeliverable')),
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, address)
);
SELECT enable_tenant_rls('whatsapp_optouts');

-- The queue is outbound_messages (migration 004/012). A template message names its template and the values for its merge fields.
ALTER TABLE outbound_messages ADD COLUMN IF NOT EXISTS template_id uuid;
ALTER TABLE outbound_messages ADD COLUMN IF NOT EXISTS template_params jsonb;
ALTER TABLE outbound_messages ADD COLUMN IF NOT EXISTS read_at timestamptz;
CREATE INDEX IF NOT EXISTS outbound_messages_whatsapp_idx ON outbound_messages (company_id, to_address, created_at DESC) WHERE channel = 'whatsapp';
CREATE INDEX IF NOT EXISTS outbound_messages_client_idx ON outbound_messages (client_id, created_at DESC) WHERE client_id IS NOT NULL;

-- Staff choose WhatsApp next to email and SMS (PLT-02). Critical alerts cannot be switched off whatever is saved here.
ALTER TABLE notification_preferences ADD COLUMN IF NOT EXISTS whatsapp boolean NOT NULL DEFAULT false;
