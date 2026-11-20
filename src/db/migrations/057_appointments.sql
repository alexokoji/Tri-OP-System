-- Appointments: a client (or any visitor) books time with someone in the company. The host is told, it shows on calendars,
-- reminders go out, and what happened is recorded afterwards.
CREATE TABLE appointments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  ref text NOT NULL,
  client_id uuid REFERENCES clients(id),
  lead_id uuid REFERENCES leads(id),
  visitor_name text,
  visitor_phone text,
  visitor_email text,
  host_id uuid NOT NULL REFERENCES users(id),
  attendee_ids uuid[] NOT NULL DEFAULT '{}',
  title text NOT NULL,
  purpose text,
  scheduled_date date NOT NULL,
  start_time text NOT NULL CHECK (start_time ~ '^[0-2][0-9]:[0-5][0-9]$'),
  duration_minutes int NOT NULL DEFAULT 30 CHECK (duration_minutes BETWEEN 5 AND 600),
  mode text NOT NULL DEFAULT 'in_person' CHECK (mode IN ('in_person', 'virtual', 'phone')),
  location text,
  meeting_link text,
  status text NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'confirmed', 'completed', 'cancelled', 'no_show')),
  notes text,
  outcome text,
  cancel_reason text,
  host_reminder_sent_at timestamptz,
  client_reminder_sent_at timestamptz,
  overdue_notified_at timestamptz,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  UNIQUE (company_id, ref)
);
CREATE INDEX appointments_date_idx ON appointments (company_id, scheduled_date, status);
CREATE INDEX appointments_host_idx ON appointments (company_id, host_id, scheduled_date);
CREATE INDEX appointments_client_idx ON appointments (company_id, client_id);
SELECT enable_tenant_rls('appointments');

ALTER TABLE interactions DROP CONSTRAINT IF EXISTS interactions_type_check;
ALTER TABLE interactions ADD CONSTRAINT interactions_type_check CHECK (type IN ('call', 'sms', 'visit', 'email', 'whatsapp', 'note', 'inspection', 'appointment'));
