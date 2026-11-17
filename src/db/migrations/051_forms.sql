-- Form builder: forms anyone with permission can build for any module, published on a public link, with submissions kept.
CREATE TABLE forms (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  module text NOT NULL DEFAULT 'general',
  slug text NOT NULL UNIQUE,                                   -- the public link: #/f/form/<slug>
  title text NOT NULL,
  description text,
  fields jsonb NOT NULL DEFAULT '[]',
  settings jsonb NOT NULL DEFAULT '{}',                        -- submit label, thank-you message, action (none, crm_lead, cx_ticket), people to notify
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'closed')),
  submission_count int NOT NULL DEFAULT 0,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);
CREATE INDEX forms_module_idx ON forms (company_id, module) WHERE deleted_at IS NULL;
SELECT enable_tenant_rls('forms');

CREATE TABLE form_submissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  form_id uuid NOT NULL REFERENCES forms(id),
  data jsonb NOT NULL,                                          -- [{ id, label, type, value }] as answered, so it still reads right if the form changes later
  result jsonb,                                                 -- what the form's action created: { lead_id } or { ticket_id }
  status text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'reviewed', 'archived')),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX form_submissions_form_idx ON form_submissions (company_id, form_id, created_at DESC);
SELECT enable_tenant_rls('form_submissions');
