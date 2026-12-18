-- One list of banks. The bank accounts in the chart of accounts ARE the bank accounts: each one gets a bank record (so statements can be
-- uploaded, reconciled and paid from) and its account number and bank name are filled in on that record.
ALTER TABLE bank_accounts ALTER COLUMN account_no DROP NOT NULL;

-- Two more groups beside Operations, Development and Savings
ALTER TABLE accounts DROP CONSTRAINT IF EXISTS accounts_bank_group_check;
ALTER TABLE accounts ADD CONSTRAINT accounts_bank_group_check CHECK (bank_group IS NULL OR bank_group IN ('operations', 'sub_operations', 'development', 'savings', 'investments'));

-- The starter banks as the accountant described them: Moniepoint = Operations, Fidelity = Sub-operations, GTBank = Savings, Wema = Investments, Providus = Development.
-- Only the untouched starter accounts are changed; a name or group someone has already edited is left alone.
UPDATE accounts SET bank_group = 'sub_operations' WHERE code = '1011' AND sub_type = 'bank' AND bank_group = 'operations' AND name = 'Fidelity – Sub-operations';
UPDATE accounts SET name = 'GTBank – Savings', bank_group = 'savings' WHERE code = '1012' AND sub_type = 'bank' AND bank_group = 'operations' AND name = 'GTBank – Sub-operations';
UPDATE accounts SET name = 'Wema – Investments', bank_group = 'investments' WHERE code = '1013' AND sub_type = 'bank' AND bank_group = 'development' AND name = 'Wema – Development';
UPDATE bank_accounts b SET name = a.name FROM accounts a WHERE a.code = b.ledger_account_code AND b.account_no IS NULL AND a.code IN ('1012', '1013') AND b.name <> a.name;

-- Every bank in the chart has a bank record
INSERT INTO bank_accounts (company_id, name, bank_name, account_no, ledger_account_code)
SELECT a.company_id, a.name, trim(split_part(a.name, ' – ', 1)), NULL, a.code
  FROM accounts a
 WHERE a.sub_type = 'bank' AND a.active
   AND NOT EXISTS (SELECT 1 FROM bank_accounts b WHERE b.company_id = a.company_id AND b.ledger_account_code = a.code)
ON CONFLICT DO NOTHING;
