-- What an applicant told the website's TARP form (sales experience, who referred them, the terms they accepted).
ALTER TABLE realtors ADD COLUMN IF NOT EXISTS application jsonb NOT NULL DEFAULT '{}';
