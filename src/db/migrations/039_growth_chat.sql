-- Growth area: chat. Do-not-disturb (CHAT-06), clients and sales shared into a conversation (CHAT-07) and the Slack history import (CHAT-10).

-- Stored per user. While it is active the person's chat notifications are not delivered; unread counts still build up in the app.
-- Times are the company's local time as HH:MM; a quiet window may cross midnight (22:00 to 07:00).
CREATE TABLE chat_dnd (
  user_id uuid PRIMARY KEY REFERENCES users(id),
  company_id uuid NOT NULL REFERENCES companies(id),
  enabled boolean NOT NULL DEFAULT false,
  until timestamptz,                                      -- a one-off pause that lifts by itself
  quiet_from text CHECK (quiet_from IS NULL OR quiet_from ~ '^([01]\d|2[0-3]):[0-5]\d$'),
  quiet_to text CHECK (quiet_to IS NULL OR quiet_to ~ '^([01]\d|2[0-3]):[0-5]\d$'),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((quiet_from IS NULL) = (quiet_to IS NULL))
);
SELECT enable_tenant_rls('chat_dnd');

-- A client or a sale can be shared as a linked record, like a task or a ticket
ALTER TABLE chat_links DROP CONSTRAINT IF EXISTS chat_links_entity_type_check;
ALTER TABLE chat_links ADD CONSTRAINT chat_links_entity_type_check CHECK (entity_type IN ('task', 'project', 'ticket', 'lead', 'client', 'sale'));

-- Messages brought in from Slack keep who wrote them and when, and cannot be imported twice
ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS source text;
ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS source_author text;
ALTER TABLE chat_messages ADD COLUMN IF NOT EXISTS source_ts text;
CREATE UNIQUE INDEX chat_messages_source_key ON chat_messages (channel_id, source_ts) WHERE source_ts IS NOT NULL;

CREATE TABLE chat_imports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  channel_id uuid NOT NULL REFERENCES chat_channels(id),
  source text NOT NULL DEFAULT 'slack',
  source_channel text NOT NULL,
  messages int NOT NULL DEFAULT 0,
  replies int NOT NULL DEFAULT 0,
  skipped int NOT NULL DEFAULT 0,                         -- already imported earlier, or empty
  unmatched_people int NOT NULL DEFAULT 0,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
SELECT enable_tenant_rls('chat_imports');
