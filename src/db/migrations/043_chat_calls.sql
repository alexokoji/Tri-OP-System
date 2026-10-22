-- Channels area: calls in chat (CHAT-09). A call is a Google Meet link shared into a conversation; people join with one click and the
-- start and the end are shown in the conversation.

CREATE TABLE chat_calls (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  channel_id uuid NOT NULL REFERENCES chat_channels(id) ON DELETE CASCADE,
  message_id uuid REFERENCES chat_messages(id) ON DELETE SET NULL,         -- the message carrying the join link
  end_message_id uuid REFERENCES chat_messages(id) ON DELETE SET NULL,
  mode text NOT NULL DEFAULT 'video' CHECK (mode IN ('video', 'voice')),
  provider text NOT NULL CHECK (provider IN ('google', 'manual')),         -- google: made through the Calendar API; manual: pasted in
  meet_url text NOT NULL,
  calendar_event_id text,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'ended')),
  started_by uuid NOT NULL REFERENCES users(id),
  started_at timestamptz NOT NULL DEFAULT now(),
  ended_by uuid REFERENCES users(id),
  ended_at timestamptz,
  ended_reason text CHECK (ended_reason IS NULL OR ended_reason IN ('ended', 'timed_out'))
);
CREATE INDEX chat_calls_channel_idx ON chat_calls (channel_id, started_at DESC);
CREATE UNIQUE INDEX chat_calls_one_active_idx ON chat_calls (channel_id) WHERE status = 'active';
SELECT enable_tenant_rls('chat_calls');

CREATE TABLE chat_call_joins (
  call_id uuid NOT NULL REFERENCES chat_calls(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id),
  company_id uuid NOT NULL REFERENCES companies(id),
  joined_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (call_id, user_id)
);
SELECT enable_tenant_rls('chat_call_joins');
