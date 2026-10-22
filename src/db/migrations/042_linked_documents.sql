-- Channels area: Google Drive links (Brief 8.2 Google Drive archive; sections 2 and 8.3: old sheets become a read-only archive in Drive and
-- old receipts stay linked from each client record). A generic list of Drive files and folders attached to any record.

CREATE TABLE linked_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  entity_type text NOT NULL CHECK (entity_type IN ('client', 'plot', 'sale', 'employee_document', 'project', 'ticket')),
  entity_id uuid NOT NULL,
  url text NOT NULL,
  provider text NOT NULL DEFAULT 'google_drive',
  drive_id text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('file', 'folder', 'document', 'spreadsheet', 'presentation', 'form')),
  category text NOT NULL DEFAULT 'other' CHECK (category IN ('receipt', 'archive', 'survey', 'contract', 'other')),
  title text NOT NULL,
  note text,
  verified boolean NOT NULL DEFAULT false,                               -- true once Google confirmed the file exists
  drive_name text,                                                       -- the file's real name, when verified
  mime_type text,
  checked_at timestamptz,
  check_error text,
  added_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, entity_type, entity_id, drive_id)
);
CREATE INDEX linked_documents_entity_idx ON linked_documents (entity_type, entity_id, created_at DESC);
SELECT enable_tenant_rls('linked_documents');
