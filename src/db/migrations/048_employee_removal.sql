-- Removing a staff member goes through approval and never deletes the record: it is archived, the login is switched off, and HR can still open it.
ALTER TABLE employees ADD COLUMN IF NOT EXISTS removed_at timestamptz;
ALTER TABLE employees ADD COLUMN IF NOT EXISTS removed_by uuid;
ALTER TABLE employees ADD COLUMN IF NOT EXISTS removal_reason text;
CREATE INDEX IF NOT EXISTS employees_removed_idx ON employees (company_id, removed_at);
