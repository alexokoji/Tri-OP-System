-- INV-08 title tracking, INV-09 site inspections

-- Survey plan, deed of assignment and C of O / Governor's Consent, each with a status and dates, per plot
CREATE TABLE plot_titles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  plot_id uuid NOT NULL REFERENCES plots(id),
  doc_type text NOT NULL CHECK (doc_type IN ('survey', 'deed', 'cofo')),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'in_progress', 'issued')),
  expected_date date,
  issued_date date,
  reference text,
  notes text,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (plot_id, doc_type)
);
CREATE INDEX plot_titles_status_idx ON plot_titles (company_id, status);
SELECT enable_tenant_rls('plot_titles');

CREATE TABLE site_inspections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  lead_id uuid REFERENCES leads(id),
  client_id uuid REFERENCES clients(id),
  estate_id uuid NOT NULL REFERENCES estates(id),
  plot_id uuid REFERENCES plots(id),
  scheduled_date date NOT NULL,
  scheduled_time text NOT NULL DEFAULT '10:00' CHECK (scheduled_time ~ '^[0-2][0-9]:[0-5][0-9]$'),
  officer_id uuid REFERENCES users(id),
  status text NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'completed', 'cancelled')),
  notes text,
  result text CHECK (result IN ('interested', 'undecided', 'not_interested')),
  outcome text,
  cancel_reason text,
  reminder_sent_at timestamptz,
  overdue_notified_at timestamptz,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  completed_by uuid,
  CHECK (lead_id IS NOT NULL OR client_id IS NOT NULL)
);
CREATE INDEX site_inspections_date_idx ON site_inspections (company_id, scheduled_date, status);
CREATE INDEX site_inspections_officer_idx ON site_inspections (company_id, officer_id, status);
SELECT enable_tenant_rls('site_inspections');
