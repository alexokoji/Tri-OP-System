-- File storage, and delivery of email and SMS.

CREATE TABLE files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  storage_key text NOT NULL UNIQUE,
  name text NOT NULL,                                     -- the original file name, made safe
  content_type text NOT NULL,                             -- what the file really is, from its contents, not what the browser said
  size_bytes bigint NOT NULL CHECK (size_bytes > 0),
  sha256 text NOT NULL,
  uploaded_by uuid NOT NULL REFERENCES users(id),
  purpose text,
  owner_type text,                                        -- set when a record takes the file; until then only the uploader can see it
  owner_id text,
  attached_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX files_owner_idx ON files (company_id, owner_type, owner_id);
CREATE INDEX files_orphans_idx ON files (created_at) WHERE owner_type IS NULL;
SELECT enable_tenant_rls('files');

-- Which of the system's own messages each person wants by email or SMS. The longest matching type prefix wins; '*' covers everything.
CREATE TABLE notification_preferences (
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  company_id uuid NOT NULL REFERENCES companies(id),
  type_prefix text NOT NULL,
  email boolean NOT NULL,
  sms boolean NOT NULL,
  PRIMARY KEY (user_id, type_prefix)
);
SELECT enable_tenant_rls('notification_preferences');

-- Addresses we must not send to again: hard bounces, spam complaints, unsubscribes
CREATE TABLE message_suppressions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  channel text NOT NULL CHECK (channel IN ('email', 'sms')),
  address text NOT NULL,
  reason text NOT NULL CHECK (reason IN ('hard_bounce', 'spam_complaint', 'unsubscribed', 'manual')),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, channel, address)
);
SELECT enable_tenant_rls('message_suppressions');

-- Delivery of the queue that realtors, clients and staff messages already go into
ALTER TABLE outbound_messages DROP CONSTRAINT IF EXISTS outbound_messages_status_check;
ALTER TABLE outbound_messages ADD CONSTRAINT outbound_messages_status_check
  CHECK (status IN ('queued', 'sending', 'sent', 'delivered', 'failed', 'bounced', 'suppressed', 'dead'));
ALTER TABLE outbound_messages ADD COLUMN user_id uuid REFERENCES users(id);                 -- set for staff recipients
ALTER TABLE outbound_messages ADD COLUMN attempts int NOT NULL DEFAULT 0;
ALTER TABLE outbound_messages ADD COLUMN next_attempt_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE outbound_messages ADD COLUMN provider text;
ALTER TABLE outbound_messages ADD COLUMN provider_message_id text;
ALTER TABLE outbound_messages ADD COLUMN last_error text;
ALTER TABLE outbound_messages ADD COLUMN delivered_at timestamptz;
ALTER TABLE outbound_messages ADD COLUMN attachments jsonb NOT NULL DEFAULT '[]';          -- [{ "file_id": "..." }]
CREATE INDEX outbound_messages_due_idx ON outbound_messages (next_attempt_at) WHERE status = 'queued';
CREATE INDEX outbound_messages_provider_idx ON outbound_messages (provider, provider_message_id) WHERE provider_message_id IS NOT NULL;
