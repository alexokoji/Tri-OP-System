-- People (tasks): soft delete. A deleted task is hidden from lists and kept; the recycle bin restores or purges it.
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS deleted_by uuid;
CREATE INDEX IF NOT EXISTS tasks_deleted_idx ON tasks (company_id, deleted_at) WHERE deleted_at IS NOT NULL;
