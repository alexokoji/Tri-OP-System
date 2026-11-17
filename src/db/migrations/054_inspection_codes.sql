-- Every site inspection has its own inspection code. The person is sent it by email and SMS; the website and Tri-Pay use it to
-- look up who they are, what they inspected and what they chose, and to allow payment once the inspection is done.
ALTER TABLE site_inspections ADD COLUMN IF NOT EXISTS inspection_code text;
ALTER TABLE site_inspections ADD COLUMN IF NOT EXISTS mode text NOT NULL DEFAULT 'physical' CHECK (mode IN ('physical', 'virtual'));
ALTER TABLE site_inspections ADD COLUMN IF NOT EXISTS source text NOT NULL DEFAULT 'staff';          -- staff, website
ALTER TABLE site_inspections ADD COLUMN IF NOT EXISTS interest_plot_ids uuid[] NOT NULL DEFAULT '{}';  -- plots the person said they like
ALTER TABLE site_inspections ADD COLUMN IF NOT EXISTS code_sent_at timestamptz;

UPDATE site_inspections
   SET inspection_code = 'INS-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 4)) || '-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 4))
 WHERE inspection_code IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS site_inspections_code_key ON site_inspections (inspection_code);
