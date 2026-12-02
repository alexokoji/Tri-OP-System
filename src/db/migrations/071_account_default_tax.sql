-- Chart of accounts (specification 6.2): each account can carry a default tax code (for example VAT standard or exempt).
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS default_tax_code_id uuid REFERENCES tax_codes(id) ON DELETE SET NULL;
