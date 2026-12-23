-- Projects: a finished project is kept and moves to the Archive after a month (or when someone archives it); it can be restored, or deleted from there.
ALTER TABLE projects ADD COLUMN IF NOT EXISTS archived_at timestamptz;
ALTER TABLE projects ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
ALTER TABLE projects ADD COLUMN IF NOT EXISTS deleted_by uuid REFERENCES users(id);
