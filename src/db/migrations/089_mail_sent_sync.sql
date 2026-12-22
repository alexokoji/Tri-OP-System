-- Mail: the Sent folder on the mail server is read too, so mail sent from the provider's own apps (Zoho, webmail, a phone) shows in Tri-OP.
ALTER TABLE mailboxes ADD COLUMN IF NOT EXISTS sent_last_uid bigint NOT NULL DEFAULT 0;
ALTER TABLE mailboxes ADD COLUMN IF NOT EXISTS sent_uid_validity bigint;
-- Server numbers are per folder, so an inbox number and a Sent number can be the same.
DROP INDEX IF EXISTS mail_messages_uid_idx;
CREATE UNIQUE INDEX mail_messages_uid_idx ON mail_messages (mailbox_id, folder, imap_uid) WHERE imap_uid IS NOT NULL AND folder IN ('inbox', 'sent');
