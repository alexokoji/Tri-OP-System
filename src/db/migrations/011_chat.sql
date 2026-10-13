-- Team chat (M-CHAT): channels, members, messages with threads, reactions, mentions, shared records, retention.
-- Staff only: every member is an active user of the company, so there are no external guests.

CREATE TABLE chat_channels (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  kind text NOT NULL CHECK (kind IN ('public', 'private', 'dm', 'group')),
  name text,                                              -- null for direct messages
  topic text,
  system_key text,                                        -- 'general' | 'announcements'
  department_id uuid REFERENCES departments(id),          -- a department's own channel, kept in step with the org chart
  post_policy text NOT NULL DEFAULT 'everyone' CHECK (post_policy IN ('everyone', 'management')),
  dm_key text,                                            -- sorted user ids, so two people have one direct conversation
  retention_days int CHECK (retention_days IS NULL OR retention_days >= 1),
  archived_at timestamptz,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((kind = 'dm') = (dm_key IS NOT NULL))
);
CREATE UNIQUE INDEX chat_channels_name_key ON chat_channels (company_id, lower(name)) WHERE kind IN ('public', 'private') AND archived_at IS NULL;
CREATE UNIQUE INDEX chat_channels_system_key ON chat_channels (company_id, system_key) WHERE system_key IS NOT NULL;
CREATE UNIQUE INDEX chat_channels_dm_key ON chat_channels (company_id, dm_key) WHERE dm_key IS NOT NULL;
CREATE UNIQUE INDEX chat_channels_department_key ON chat_channels (company_id, department_id) WHERE department_id IS NOT NULL;
SELECT enable_tenant_rls('chat_channels');

CREATE TABLE chat_members (
  channel_id uuid NOT NULL REFERENCES chat_channels(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id),
  company_id uuid NOT NULL REFERENCES companies(id),
  role text NOT NULL DEFAULT 'member' CHECK (role IN ('member', 'admin')),
  auto boolean NOT NULL DEFAULT false,                    -- placed there by the org chart, so removed with it
  last_read_seq bigint NOT NULL DEFAULT 0,
  muted boolean NOT NULL DEFAULT false,
  joined_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (channel_id, user_id)
);
CREATE INDEX chat_members_user_idx ON chat_members (user_id);
SELECT enable_tenant_rls('chat_members');

-- seq is a global order and the cursor clients sync from. Messages always carry created_at so the table can be partitioned by month.
CREATE TABLE chat_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  seq bigserial NOT NULL UNIQUE,
  company_id uuid NOT NULL REFERENCES companies(id),
  channel_id uuid NOT NULL REFERENCES chat_channels(id) ON DELETE CASCADE,
  author_id uuid NOT NULL REFERENCES users(id),
  parent_id uuid REFERENCES chat_messages(id) ON DELETE CASCADE,     -- a reply in a thread; threads are one level deep
  kind text NOT NULL DEFAULT 'text' CHECK (kind IN ('text', 'system')),
  body text NOT NULL,
  mention_all boolean NOT NULL DEFAULT false,
  edited_at timestamptz,
  deleted_at timestamptz,
  deleted_by uuid,
  pinned_at timestamptz,
  pinned_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX chat_messages_channel_idx ON chat_messages (channel_id, seq DESC);
CREATE INDEX chat_messages_parent_idx ON chat_messages (parent_id) WHERE parent_id IS NOT NULL;
CREATE INDEX chat_messages_created_idx ON chat_messages (company_id, created_at);
SELECT enable_tenant_rls('chat_messages');

-- Every earlier wording of an edited message is kept
CREATE TABLE chat_message_edits (
  id bigserial PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id),
  message_id uuid NOT NULL REFERENCES chat_messages(id) ON DELETE CASCADE,
  body text NOT NULL,
  edited_by uuid,
  at timestamptz NOT NULL DEFAULT now()
);
SELECT enable_tenant_rls('chat_message_edits', 'company_id', 'SELECT, INSERT');

CREATE TABLE chat_mentions (
  message_id uuid NOT NULL REFERENCES chat_messages(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id),
  company_id uuid NOT NULL REFERENCES companies(id),
  PRIMARY KEY (message_id, user_id)
);
SELECT enable_tenant_rls('chat_mentions');

CREATE TABLE chat_reactions (
  message_id uuid NOT NULL REFERENCES chat_messages(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id),
  company_id uuid NOT NULL REFERENCES companies(id),
  emoji text NOT NULL,
  at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (message_id, user_id, emoji)
);
SELECT enable_tenant_rls('chat_reactions');

-- Files are held by reference (a link) until object storage is chosen
CREATE TABLE chat_attachments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  message_id uuid NOT NULL REFERENCES chat_messages(id) ON DELETE CASCADE,
  name text NOT NULL,
  url text NOT NULL,
  size_bytes bigint,
  content_type text
);
CREATE INDEX chat_attachments_message_idx ON chat_attachments (message_id);
SELECT enable_tenant_rls('chat_attachments');

-- A record shared into a conversation. The link grants nothing: opening the record still needs its own module's permission.
CREATE TABLE chat_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  message_id uuid NOT NULL REFERENCES chat_messages(id) ON DELETE CASCADE,
  entity_type text NOT NULL CHECK (entity_type IN ('task', 'project', 'ticket', 'lead')),
  entity_id uuid NOT NULL,
  label text NOT NULL
);
CREATE INDEX chat_links_message_idx ON chat_links (message_id);
CREATE INDEX chat_links_entity_idx ON chat_links (entity_type, entity_id);
SELECT enable_tenant_rls('chat_links');

CREATE TABLE chat_presence (
  user_id uuid PRIMARY KEY REFERENCES users(id),
  company_id uuid NOT NULL REFERENCES companies(id),
  last_seen_at timestamptz NOT NULL DEFAULT now()
);
SELECT enable_tenant_rls('chat_presence');
