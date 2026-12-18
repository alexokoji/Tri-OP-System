-- Staff IDs read TR-SLS-FSTA-012: company, department code, employment type code, staff number.
ALTER TABLE departments ADD COLUMN IF NOT EXISTS code text;
CREATE UNIQUE INDEX IF NOT EXISTS departments_code_uq ON departments (company_id, upper(code)) WHERE code IS NOT NULL;

UPDATE departments SET code = CASE lower(name)
    WHEN 'marketing' THEN 'MKT' WHEN 'finance' THEN 'FIN' WHEN 'customer experience' THEN 'CMX' WHEN 'realtors development' THEN 'RGD'
    WHEN 'director' THEN 'DIR' WHEN 'directors' THEN 'DIR' WHEN 'executive' THEN 'DIR' WHEN 'operations' THEN 'OPS' WHEN 'sales' THEN 'SLS'
    WHEN 'hr' THEN 'HRM' WHEN 'human resources' THEN 'HRM' END
  WHERE code IS NULL;

-- Hybrid, consultant and remote staff join full time, part time, contract and intern.
DO $$
DECLARE c text;
BEGIN
  FOR c IN SELECT conname FROM pg_constraint WHERE conrelid = 'employees'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%employment_type%' LOOP
    EXECUTE format('ALTER TABLE employees DROP CONSTRAINT %I', c);
  END LOOP;
END $$;
ALTER TABLE employees ADD CONSTRAINT employees_employment_type_check CHECK (employment_type IN ('full_time', 'part_time', 'contract', 'intern', 'hybrid', 'consultant', 'remote'));
