-- A fuller employee profile: personal details, next of kin, education, professional certifications, work history, referees, skills and extra
-- information HR adds over time. Medical details are kept with the encrypted protected data (employee_sensitive), not here.
ALTER TABLE employees ADD COLUMN IF NOT EXISTS profile jsonb NOT NULL DEFAULT '{}';
