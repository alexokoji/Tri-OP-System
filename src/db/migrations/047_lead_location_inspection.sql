-- The lead form asks where the person is and whether they are ready for an inspection now.
ALTER TABLE leads ADD COLUMN IF NOT EXISTS location text;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS ready_for_inspection boolean;   -- null = not asked
