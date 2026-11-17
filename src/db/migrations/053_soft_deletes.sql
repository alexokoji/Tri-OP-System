-- Deleting an announcement or an HR document hides it; the record and the file are kept for the audit trail.
ALTER TABLE announcements ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
ALTER TABLE announcements ADD COLUMN IF NOT EXISTS deleted_by uuid;
ALTER TABLE employee_documents ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
ALTER TABLE employee_documents ADD COLUMN IF NOT EXISTS deleted_by uuid;
