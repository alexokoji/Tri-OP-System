-- Accounting step 6 (specification 21): management packs, each saved with a version number.
CREATE TABLE report_packs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  version int NOT NULL,
  name text NOT NULL,
  period_label text NOT NULL,
  from_date date NOT NULL,
  to_date date NOT NULL,
  params jsonb NOT NULL DEFAULT '{}',
  checks jsonb NOT NULL DEFAULT '[]',
  pdf_file_id uuid REFERENCES files(id),
  xlsx_file_id uuid REFERENCES files(id),
  zip_file_id uuid REFERENCES files(id),
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX report_packs_idx ON report_packs (company_id, created_at DESC);
SELECT enable_tenant_rls('report_packs');
