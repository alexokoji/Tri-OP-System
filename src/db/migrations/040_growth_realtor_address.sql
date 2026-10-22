-- Growth area: the home address that a realtor gives on Form A.
ALTER TABLE realtors ADD COLUMN IF NOT EXISTS home_address text;
