-- Mail: company email addresses used from inside Tri-OP. Each mailbox is one address on the company's mail server (or its own server);
-- staff are given access to it, read its inbox here and send from it. Passwords are stored encrypted and never returned.

CREATE TABLE mailboxes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  address text NOT NULL CHECK (address = lower(address) AND address ~ '^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,}$'),
  display_name text NOT NULL DEFAULT '',
  signature text NOT NULL DEFAULT '',
  login text,                                    -- the sign-in name on the mail server; the address itself when empty
  pass_enc text,                                 -- encrypted password
  server jsonb,                                  -- optional own servers: {smtp:{host,port,secure}, imap:{host,port,secure}}; otherwise the company's
  active boolean NOT NULL DEFAULT true,
  last_sync_at timestamptz,
  last_uid bigint NOT NULL DEFAULT 0,
  uid_validity bigint,
  sync_error text,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, address)
);
SELECT enable_tenant_rls('mailboxes');

-- Who may use a mailbox. Opening and sending are separate: can_send false is read-only.
CREATE TABLE mailbox_members (
  mailbox_id uuid NOT NULL REFERENCES mailboxes(id) ON DELETE CASCADE,
  user_id uuid NOT NULL,
  company_id uuid NOT NULL REFERENCES companies(id),
  can_send boolean NOT NULL DEFAULT true,
  PRIMARY KEY (mailbox_id, user_id)
);
CREATE INDEX mailbox_members_user_idx ON mailbox_members (user_id);
SELECT enable_tenant_rls('mailbox_members');

CREATE TABLE mail_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  mailbox_id uuid NOT NULL REFERENCES mailboxes(id) ON DELETE CASCADE,
  folder text NOT NULL DEFAULT 'inbox' CHECK (folder IN ('inbox', 'sent', 'drafts', 'trash')),
  direction text NOT NULL DEFAULT 'in' CHECK (direction IN ('in', 'out')),
  message_id text,                               -- the Message-ID header
  in_reply_to text,
  thread_key text,                               -- the first message of the conversation
  imap_uid bigint,
  from_name text,
  from_addr text,
  to_addrs jsonb NOT NULL DEFAULT '[]',          -- [{name,email}]
  cc_addrs jsonb NOT NULL DEFAULT '[]',
  bcc_addrs jsonb NOT NULL DEFAULT '[]',
  subject text NOT NULL DEFAULT '',
  body_text text NOT NULL DEFAULT '',
  body_html text,
  snippet text NOT NULL DEFAULT '',
  attachments jsonb NOT NULL DEFAULT '[]',       -- [{name,type,size,file_id | key}]
  is_read boolean NOT NULL DEFAULT false,
  is_starred boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'received' CHECK (status IN ('received', 'sent', 'draft', 'failed')),
  error text,
  sent_by uuid,
  template_id uuid,
  message_date timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX mail_messages_uid_idx ON mail_messages (mailbox_id, imap_uid) WHERE imap_uid IS NOT NULL AND direction = 'in';
CREATE INDEX mail_messages_list_idx ON mail_messages (mailbox_id, folder, message_date DESC);
CREATE INDEX mail_messages_thread_idx ON mail_messages (mailbox_id, thread_key);
SELECT enable_tenant_rls('mail_messages');

CREATE TABLE mail_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  name text NOT NULL,
  category text NOT NULL DEFAULT '',
  subject text NOT NULL DEFAULT '',
  body text NOT NULL DEFAULT '',
  active boolean NOT NULL DEFAULT true,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, name)
);
SELECT enable_tenant_rls('mail_templates');

