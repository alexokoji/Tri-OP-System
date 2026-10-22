-- Plot transfer, restructure and revocation (workflow 3); CRM soft delete and call logging

CREATE TABLE sale_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  request_no text NOT NULL,
  sale_id uuid NOT NULL REFERENCES sales(id),
  type text NOT NULL CHECK (type IN ('transfer', 'restructure', 'revocation')),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'applied', 'rejected', 'returned')),
  reason text NOT NULL,
  to_client_id uuid REFERENCES clients(id),              -- transfer
  new_plan_ref text,                                     -- restructure
  new_plan_name text,
  refund_kobo bigint NOT NULL DEFAULT 0 CHECK (refund_kobo >= 0),    -- revocation
  release_plot boolean NOT NULL DEFAULT true,            -- revocation: put the plot back on sale
  requested_by uuid NOT NULL REFERENCES users(id),
  approval_id uuid,
  decided_at timestamptz,
  applied_at timestamptz,
  decision_note text,
  result jsonb NOT NULL DEFAULT '{}',
  letter_type text,                                      -- the letter this change needs, issued through the documents register
  letter_status text NOT NULL DEFAULT 'pending' CHECK (letter_status IN ('pending', 'issued')),
  letter_code text,
  letter_issued_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, request_no)
);
-- one change at a time per sale
CREATE UNIQUE INDEX sale_requests_one_open ON sale_requests (sale_id) WHERE status = 'pending';
CREATE INDEX sale_requests_sale_idx ON sale_requests (company_id, sale_id, created_at);
SELECT enable_tenant_rls('sale_requests');

-- Soft delete (CRM): rows stay for the recycle bin and the audit trail
ALTER TABLE leads ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS deleted_by uuid;
ALTER TABLE clients ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
ALTER TABLE clients ADD COLUMN IF NOT EXISTS deleted_by uuid;
-- a deleted client no longer holds its phone number
DROP INDEX IF EXISTS clients_phone_key;
CREATE UNIQUE INDEX clients_phone_key ON clients (company_id, phone_norm) WHERE phone_norm IS NOT NULL AND deleted_at IS NULL;

-- CRM-05: a phone call, an SMS and a note are different things; calls carry direction, length and result
ALTER TABLE interactions DROP CONSTRAINT IF EXISTS interactions_type_check;
ALTER TABLE interactions ADD CONSTRAINT interactions_type_check CHECK (type IN ('call', 'sms', 'visit', 'email', 'whatsapp', 'note', 'inspection'));
ALTER TABLE interactions ADD COLUMN IF NOT EXISTS direction text CHECK (direction IS NULL OR direction IN ('inbound', 'outbound'));
ALTER TABLE interactions ADD COLUMN IF NOT EXISTS duration_min int CHECK (duration_min IS NULL OR duration_min >= 0);
ALTER TABLE interactions ADD COLUMN IF NOT EXISTS outcome text;
