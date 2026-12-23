-- Tasks: a finished task is kept, greyed out, and moves to the Archive after a few days (or when someone archives it). Reopening it brings it back.
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS archived_at timestamptz;
