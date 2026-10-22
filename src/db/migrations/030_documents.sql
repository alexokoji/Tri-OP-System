-- Platform: branded document templates (PLT-03) and the register of every document issued.

CREATE TABLE document_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  type text NOT NULL,                           -- offer, allocation, receipt ... (the letters the screens issue)
  name text NOT NULL,
  body text NOT NULL,                           -- HTML with {{merge.fields}}
  is_default boolean NOT NULL DEFAULT true,     -- false once the company has edited it
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, type)
);
SELECT enable_tenant_rls('document_templates');

-- One row per issued document. The wording is frozen at issue; only the status can change afterwards.
CREATE TABLE issued_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  code text NOT NULL UNIQUE,                    -- the verification code printed in the QR code
  reference_no text,                            -- sequential register number (numbering key "document")
  type text NOT NULL,
  title text NOT NULL,
  body_html text NOT NULL,
  related_type text,                            -- sale, payment, client ...
  related_id text,
  sale_id uuid,
  client_id uuid,
  payment_id uuid,
  sale_no text,
  client_name text,
  verify_url text,
  issued_by uuid,
  issued_at timestamptz NOT NULL DEFAULT now(),
  status text NOT NULL DEFAULT 'valid' CHECK (status IN ('valid', 'void')),
  void_reason text,
  voided_by uuid,
  voided_at timestamptz
);
CREATE INDEX issued_documents_company_idx ON issued_documents (company_id, issued_at DESC);
CREATE INDEX issued_documents_related_idx ON issued_documents (company_id, related_type, related_id);
CREATE INDEX issued_documents_sale_idx ON issued_documents (company_id, sale_id);
SELECT enable_tenant_rls('issued_documents', 'company_id', 'SELECT, INSERT, UPDATE');

CREATE OR REPLACE FUNCTION issued_documents_guard() RETURNS trigger AS $$
BEGIN
  IF (NEW.code, NEW.type, NEW.title, NEW.body_html, NEW.company_id, NEW.issued_at, NEW.issued_by, NEW.reference_no)
     IS DISTINCT FROM (OLD.code, OLD.type, OLD.title, OLD.body_html, OLD.company_id, OLD.issued_at, OLD.issued_by, OLD.reference_no) THEN
    RAISE EXCEPTION 'an issued document cannot be edited; void it and issue a new one' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER issued_documents_guard BEFORE UPDATE ON issued_documents FOR EACH ROW EXECUTE FUNCTION issued_documents_guard();
