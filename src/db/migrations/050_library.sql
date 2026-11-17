-- Documents module: files people upload and share with departments, named people, or the whole company.
CREATE TABLE library_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  title text NOT NULL,
  description text,
  category text,
  access text NOT NULL DEFAULT 'restricted' CHECK (access IN ('restricted', 'company')),   -- restricted = the owner and whoever it is shared with
  file_id uuid NOT NULL,
  file_name text NOT NULL,
  content_type text NOT NULL,
  size_bytes bigint NOT NULL,
  owner_id uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz,
  deleted_by uuid
);
CREATE INDEX library_documents_owner_idx ON library_documents (company_id, owner_id) WHERE deleted_at IS NULL;
SELECT enable_tenant_rls('library_documents');

-- Who a restricted document is shared with: a whole department (and the departments under it) or one person.
CREATE TABLE library_shares (
  document_id uuid NOT NULL REFERENCES library_documents(id) ON DELETE CASCADE,
  company_id uuid NOT NULL REFERENCES companies(id),
  kind text NOT NULL CHECK (kind IN ('department', 'user')),
  target_id uuid NOT NULL,
  shared_by uuid,
  shared_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (document_id, kind, target_id)
);
CREATE INDEX library_shares_target_idx ON library_shares (company_id, kind, target_id);
SELECT enable_tenant_rls('library_shares');
