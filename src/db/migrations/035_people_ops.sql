-- People (OPS-13 development projects per estate, OPS-15 facility requests).

-- Contractors engaged on a development project, with what they were contracted for.
CREATE TABLE project_contractors (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name text NOT NULL,
  trade text,                                              -- scope of work, e.g. "Earthworks and drainage"
  contact_name text,
  phone text,
  email text,
  contract_value_kobo bigint NOT NULL DEFAULT 0 CHECK (contract_value_kobo >= 0),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'completed', 'terminated')),
  note text,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, name)
);
SELECT enable_tenant_rls('project_contractors');

-- Cost entries: what was actually spent on site, against the project budget. Entries are voided with a reason, never deleted.
CREATE TABLE project_costs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  contractor_id uuid REFERENCES project_contractors(id),
  contractor_name text NOT NULL,
  description text NOT NULL,
  category text NOT NULL DEFAULT 'works' CHECK (category IN ('works', 'materials', 'labour', 'equipment', 'professional', 'other')),
  amount_kobo bigint NOT NULL CHECK (amount_kobo > 0),
  cost_date date NOT NULL,
  reference text,                                          -- invoice or requisition number
  recorded_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  voided_at timestamptz,
  voided_by uuid,
  void_reason text
);
CREATE INDEX project_costs_idx ON project_costs (project_id, cost_date);
SELECT enable_tenant_rls('project_costs');

-- Site photos (files service); a photo can be tied to the date it was taken and to a milestone.
CREATE TABLE project_photos (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  file_ref text NOT NULL,
  file_name text,
  caption text,
  taken_on date,
  milestone_id uuid REFERENCES milestones(id),
  uploaded_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX project_photos_idx ON project_photos (project_id, created_at DESC);
SELECT enable_tenant_rls('project_photos');

-- Facility management requests for properties Triconna manages (owners and residents).
CREATE TABLE facility_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  request_no text NOT NULL,
  property text NOT NULL,                                  -- the managed property, e.g. "Palmgrove Court, Block B"
  client_id uuid REFERENCES clients(id),                   -- the owner or resident, when they are a client
  estate_id uuid REFERENCES estates(id),
  category text NOT NULL DEFAULT 'Other',
  priority text NOT NULL DEFAULT 'normal' CHECK (priority IN ('low', 'normal', 'high', 'urgent')),
  description text NOT NULL,
  status text NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'assigned', 'in_progress', 'completed', 'cancelled')),
  assignee_id uuid REFERENCES users(id),
  cost_kobo bigint NOT NULL DEFAULT 0 CHECK (cost_kobo >= 0),
  due_date date,
  completion_note text,
  completed_at timestamptz,
  completed_by uuid,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, request_no)
);
CREATE INDEX facility_requests_idx ON facility_requests (company_id, status, created_at DESC);
SELECT enable_tenant_rls('facility_requests');

CREATE TABLE facility_request_notes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  request_id uuid NOT NULL REFERENCES facility_requests(id) ON DELETE CASCADE,
  author_id uuid,
  kind text NOT NULL DEFAULT 'note' CHECK (kind IN ('note', 'status', 'assignment', 'cost', 'completion')),
  body text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX facility_request_notes_idx ON facility_request_notes (request_id, created_at);
SELECT enable_tenant_rls('facility_request_notes', 'company_id', 'SELECT, INSERT');
