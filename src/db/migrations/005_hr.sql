-- HR and administration (M-HR): employees, protected data, documents, leave, attendance, announcements, checklists, payroll inputs.

CREATE TABLE employees (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  employee_no text NOT NULL,
  user_id uuid UNIQUE REFERENCES users(id),               -- the login, once IT has created one
  full_name text NOT NULL,
  personal_email text,
  phone text,
  date_of_birth date,
  gender text,
  address text,
  job_title text,
  grade text,
  employment_type text NOT NULL DEFAULT 'full_time' CHECK (employment_type IN ('full_time', 'part_time', 'contract', 'intern')),
  department_id uuid REFERENCES departments(id),
  line_manager_id uuid REFERENCES employees(id),
  work_location text,
  start_date date NOT NULL,
  end_date date,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'exiting', 'exited')),
  emergency_contact jsonb NOT NULL DEFAULT '{}',          -- { name, phone, relationship }
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, employee_no),
  CHECK (line_manager_id IS NULL OR line_manager_id <> id)
);
CREATE INDEX employees_dept_idx ON employees (company_id, department_id);
SELECT enable_tenant_rls('employees');

-- Salary, national ID, bank and tax details are encrypted by the application before they reach this table.
CREATE TABLE employee_sensitive (
  employee_id uuid PRIMARY KEY REFERENCES employees(id) ON DELETE CASCADE,
  company_id uuid NOT NULL REFERENCES companies(id),
  ciphertext text NOT NULL,
  updated_by uuid,
  updated_at timestamptz NOT NULL DEFAULT now()
);
SELECT enable_tenant_rls('employee_sensitive');

CREATE TABLE disciplinary_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  employee_id uuid NOT NULL REFERENCES employees(id),
  kind text NOT NULL CHECK (kind IN ('query', 'warning', 'final_warning', 'suspension', 'other')),
  occurred_on date NOT NULL,
  summary text NOT NULL,
  issued_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
SELECT enable_tenant_rls('disciplinary_records', 'company_id', 'SELECT, INSERT');

CREATE TABLE employee_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  employee_id uuid NOT NULL REFERENCES employees(id),
  doc_type text NOT NULL CHECK (doc_type IN ('contract', 'id', 'certificate', 'guarantor_form', 'offer_letter', 'other')),
  title text NOT NULL,
  file_ref text NOT NULL,                                  -- object-storage key or URL
  file_name text,
  mime_type text,
  issued_on date,
  expires_on date,
  expiry_alerted_at timestamptz,
  uploaded_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX employee_documents_expiry_idx ON employee_documents (company_id, expires_on) WHERE expires_on IS NOT NULL;
SELECT enable_tenant_rls('employee_documents');

CREATE TABLE leave_types (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  key text NOT NULL,
  name text NOT NULL,
  days_per_year numeric(5, 1),                             -- null = no fixed limit (e.g. unpaid)
  paid boolean NOT NULL DEFAULT true,
  active boolean NOT NULL DEFAULT true,
  UNIQUE (company_id, key)
);
SELECT enable_tenant_rls('leave_types');

CREATE TABLE leave_adjustments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  employee_id uuid NOT NULL REFERENCES employees(id),
  leave_type_id uuid NOT NULL REFERENCES leave_types(id),
  year int NOT NULL,
  days numeric(5, 1) NOT NULL,
  reason text NOT NULL,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
SELECT enable_tenant_rls('leave_adjustments', 'company_id', 'SELECT, INSERT');

CREATE TABLE holidays (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  holiday_date date NOT NULL,
  name text NOT NULL,
  UNIQUE (company_id, holiday_date)
);
SELECT enable_tenant_rls('holidays');

CREATE TABLE leave_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  employee_id uuid NOT NULL REFERENCES employees(id),
  leave_type_id uuid NOT NULL REFERENCES leave_types(id),
  start_date date NOT NULL,
  end_date date NOT NULL,
  days numeric(4, 1) NOT NULL CHECK (days > 0),
  half_day boolean NOT NULL DEFAULT false,
  reason text,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'returned', 'cancelled')),
  approval_request_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  cancelled_at timestamptz,
  CHECK (end_date >= start_date),
  CHECK (extract(year FROM start_date) = extract(year FROM end_date))
);
CREATE INDEX leave_requests_emp_idx ON leave_requests (employee_id, start_date);
CREATE INDEX leave_requests_range_idx ON leave_requests (company_id, start_date, end_date);
SELECT enable_tenant_rls('leave_requests');

CREATE TABLE attendance_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  employee_id uuid NOT NULL REFERENCES employees(id),
  user_id uuid NOT NULL REFERENCES users(id),
  work_date date NOT NULL,
  clock_in timestamptz NOT NULL,
  clock_out timestamptz,
  mode text NOT NULL CHECK (mode IN ('office', 'remote', 'field')),
  verified boolean NOT NULL DEFAULT false,
  verification text,                                       -- 'network' | 'geofence' | 'none'
  ip text,
  lat numeric(9, 6),
  lng numeric(9, 6),
  late_minutes int NOT NULL DEFAULT 0,
  flags text[] NOT NULL DEFAULT '{}',                      -- late, missed_clock_out, unverified_office, on_leave, corrected
  note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (employee_id, work_date)
);
CREATE INDEX attendance_user_idx ON attendance_entries (company_id, user_id, work_date DESC);
SELECT enable_tenant_rls('attendance_entries');

CREATE TABLE attendance_corrections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  entry_id uuid NOT NULL REFERENCES attendance_entries(id),
  before jsonb NOT NULL,
  after jsonb NOT NULL,
  reason text NOT NULL,
  approval_request_id uuid,
  at timestamptz NOT NULL DEFAULT now()
);
SELECT enable_tenant_rls('attendance_corrections', 'company_id', 'SELECT, INSERT');

CREATE TABLE announcements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  title text NOT NULL,
  body text NOT NULL,
  department_id uuid REFERENCES departments(id),           -- null = whole company
  requires_ack boolean NOT NULL DEFAULT false,             -- policy acknowledgement
  published_by uuid REFERENCES users(id),
  published_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz
);
SELECT enable_tenant_rls('announcements');

CREATE TABLE announcement_reads (
  announcement_id uuid NOT NULL REFERENCES announcements(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id),
  company_id uuid NOT NULL REFERENCES companies(id),
  read_at timestamptz NOT NULL DEFAULT now(),
  acknowledged_at timestamptz,
  PRIMARY KEY (announcement_id, user_id)
);
SELECT enable_tenant_rls('announcement_reads');

-- Onboarding and offboarding checklist templates; starting one creates tasks for HR, IT, Finance and the line manager.
CREATE TABLE hr_checklist_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  kind text NOT NULL CHECK (kind IN ('onboarding', 'offboarding')),
  items jsonb NOT NULL,                                    -- [{ title, owner: hr|it|finance|line_manager, due_days }]
  UNIQUE (company_id, kind)
);
SELECT enable_tenant_rls('hr_checklist_templates');

CREATE TABLE payroll_adjustments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  employee_id uuid NOT NULL REFERENCES employees(id),
  month text NOT NULL CHECK (month ~ '^\d{4}-\d{2}$'),
  kind text NOT NULL CHECK (kind IN ('allowance', 'deduction')),
  label text NOT NULL,
  amount_kobo bigint NOT NULL CHECK (amount_kobo > 0),
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
SELECT enable_tenant_rls('payroll_adjustments');
