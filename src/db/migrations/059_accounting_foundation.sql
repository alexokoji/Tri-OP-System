-- Accounting foundation (specification sections 3 to 6, 15): the starter chart of accounts, account fields, estate and department tags on ledger lines.
-- Today's accounts are renumbered to the specification's codes. The account rows keep their ids, so every journal line and history stays attached.

ALTER TABLE accounts ADD COLUMN IF NOT EXISTS sub_type text;
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS parent_id uuid REFERENCES accounts(id);
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS is_control boolean NOT NULL DEFAULT false;
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS bank_group text CHECK (bank_group IS NULL OR bank_group IN ('operations', 'development'));
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS description text;

-- Tags so reports can be filtered by estate or department (specification rule 11)
ALTER TABLE journal_lines ADD COLUMN IF NOT EXISTS estate_id uuid REFERENCES estates(id);
ALTER TABLE journal_lines ADD COLUMN IF NOT EXISTS department_id uuid REFERENCES departments(id);
CREATE INDEX IF NOT EXISTS journal_lines_estate_idx ON journal_lines (company_id, estate_id) WHERE estate_id IS NOT NULL;

-- ---------- renumber today's accounts ----------
CREATE TEMP TABLE acct_map (old_code text PRIMARY KEY, new_code text NOT NULL, new_name text NOT NULL) ON COMMIT DROP;
INSERT INTO acct_map VALUES
  ('1010', '1010', 'Moniepoint – Operations (main)'), ('1020', '1050', 'Petty Cash – Head Office'), ('1030', '1011', 'Fidelity – Sub-operations'),
  ('1100', '1100', 'Trade Receivables – Clients'), ('1300', '1320', 'Input VAT'), ('1500', '1520', 'Office Equipment, Furniture & Computers'), ('1510', '1590', 'Accumulated Depreciation'),
  ('2100', '2010', 'Trade Payables – Suppliers'), ('2200', '2040', 'Realtor Commission Payable'), ('2300', '2100', 'VAT Payable'), ('2310', '2110', 'WHT Payable'), ('2400', '2120', 'PAYE Payable'),
  ('3000', '3010', 'Share Capital'),
  ('4000', '4010', 'Sales – Plots & Land'), ('4100', '4030', 'Documentation & Survey Fees'), ('4200', '4090', 'Gain on Disposal of Assets'), ('4300', '4040', 'Interest Income'),
  ('5100', '6030', 'Realtor Commissions'), ('5200', '6200', 'Rent, Utilities & Office'), ('5250', '6800', 'Bank Charges'), ('5300', '6100', 'Marketing & Events'), ('5400', '6010', 'Salaries & Staff Costs'), ('5500', '6700', 'Depreciation');

-- two steps, so a new code that is also somebody's old code (2100) never clashes
UPDATE accounts a SET code = 'tmp:' || a.code FROM acct_map m WHERE a.code = m.old_code;
UPDATE accounts a SET code = m.new_code, name = m.new_name FROM acct_map m WHERE a.code = 'tmp:' || m.old_code;

-- every place that stores an account code follows the renumbering
UPDATE posting_rules p SET debit_account_code = m.new_code FROM acct_map m WHERE p.debit_account_code = m.old_code;
UPDATE posting_rules p SET credit_account_code = m.new_code FROM acct_map m WHERE p.credit_account_code = m.old_code;
UPDATE expense_requisitions r SET expense_account_code = m.new_code FROM acct_map m WHERE r.expense_account_code = m.old_code;
UPDATE bill_lines r SET expense_account_code = m.new_code FROM acct_map m WHERE r.expense_account_code = m.old_code;
UPDATE bank_accounts r SET ledger_account_code = m.new_code FROM acct_map m WHERE r.ledger_account_code = m.old_code;
UPDATE fixed_assets r SET asset_account_code = m.new_code FROM acct_map m WHERE r.asset_account_code = m.old_code;
UPDATE fixed_assets r SET accumulated_account_code = m.new_code FROM acct_map m WHERE r.accumulated_account_code = m.old_code;
UPDATE fixed_assets r SET expense_account_code = m.new_code FROM acct_map m WHERE r.expense_account_code = m.old_code;
ALTER TABLE expense_requisitions ALTER COLUMN expense_account_code SET DEFAULT '6200';
ALTER TABLE bill_lines ALTER COLUMN expense_account_code SET DEFAULT '6200';
ALTER TABLE fixed_assets ALTER COLUMN asset_account_code SET DEFAULT '1520';
ALTER TABLE fixed_assets ALTER COLUMN accumulated_account_code SET DEFAULT '1590';
ALTER TABLE fixed_assets ALTER COLUMN expense_account_code SET DEFAULT '6700';
-- journals waiting for approval carry their lines as JSON
UPDATE manual_journals mj SET lines = (
  SELECT coalesce(jsonb_agg(CASE WHEN m.new_code IS NOT NULL THEN jsonb_set(l, '{account_code}', to_jsonb(m.new_code)) ELSE l END ORDER BY o), '[]'::jsonb)
    FROM jsonb_array_elements(mj.lines) WITH ORDINALITY AS t(l, o) LEFT JOIN acct_map m ON m.old_code = l->>'account_code')
 WHERE mj.status = 'pending';

-- ---------- the starter chart (specification 6.3), added to every company that lacks an account ----------
CREATE TEMP TABLE acct_seed (code text, name text, type text, sub_type text, is_control boolean, bank_group text) ON COMMIT DROP;
INSERT INTO acct_seed VALUES
  ('1010', 'Moniepoint – Operations (main)', 'asset', 'bank', false, 'operations'), ('1011', 'Fidelity – Sub-operations', 'asset', 'bank', false, 'operations'), ('1012', 'GTBank – Sub-operations', 'asset', 'bank', false, 'operations'),
  ('1013', 'Wema – Development', 'asset', 'bank', false, 'development'), ('1014', 'Providus – Development', 'asset', 'bank', false, 'development'), ('1050', 'Petty Cash – Head Office', 'asset', 'cash', false, NULL),
  ('1100', 'Trade Receivables – Clients', 'asset', 'receivable', true, NULL), ('1110', 'Staff Advances', 'asset', 'receivable', false, NULL),
  ('1200', 'Inventory – Plots Held for Sale', 'asset', 'inventory', true, NULL), ('1210', 'Estate Development in Progress', 'asset', 'inventory', false, NULL),
  ('1300', 'Prepayments', 'asset', 'prepayment', false, NULL), ('1320', 'Input VAT', 'asset', 'tax', false, NULL),
  ('1500', 'Land & Buildings (own use)', 'asset', 'fixed_asset', true, NULL), ('1510', 'Motor Vehicles', 'asset', 'fixed_asset', true, NULL),
  ('1520', 'Office Equipment, Furniture & Computers', 'asset', 'fixed_asset', true, NULL), ('1590', 'Accumulated Depreciation', 'asset', 'accumulated_depreciation', true, NULL),
  ('2010', 'Trade Payables – Suppliers', 'liability', 'payable', true, NULL), ('2020', 'Accrued Expenses', 'liability', 'accrual', false, NULL), ('2030', 'Customer Deposits & Instalments', 'liability', 'customer_deposit', false, NULL),
  ('2040', 'Realtor Commission Payable', 'liability', 'payable', false, NULL), ('2050', 'Staff Reimbursements Payable', 'liability', 'payable', false, NULL), ('2060', 'Net Salaries Payable', 'liability', 'payable', false, NULL),
  ('2100', 'VAT Payable', 'liability', 'tax', false, NULL), ('2110', 'WHT Payable', 'liability', 'tax', false, NULL), ('2120', 'PAYE Payable', 'liability', 'tax', false, NULL),
  ('2130', 'Pension Payable', 'liability', 'tax', false, NULL), ('2140', 'Income Tax Payable', 'liability', 'tax', false, NULL), ('2500', 'Bank Loan – Long Term', 'liability', 'loan', false, NULL),
  ('3010', 'Share Capital', 'equity', 'capital', false, NULL), ('3020', 'Retained Earnings', 'equity', 'retained_earnings', false, NULL), ('3900', 'Opening Balance Equity (temporary)', 'equity', 'opening_balance', false, NULL),
  ('4010', 'Sales – Plots & Land', 'income', 'sales', false, NULL), ('4020', 'Sales – Houses', 'income', 'sales', false, NULL), ('4030', 'Documentation & Survey Fees', 'income', 'other_income', false, NULL),
  ('4040', 'Interest Income', 'income', 'other_income', false, NULL), ('4050', 'Rental Income', 'income', 'other_income', false, NULL), ('4090', 'Gain on Disposal of Assets', 'income', 'other_income', false, NULL),
  ('5010', 'Cost of Plots Sold', 'expense', 'cost_of_sales', false, NULL), ('5020', 'Cost of Houses Sold', 'expense', 'cost_of_sales', false, NULL),
  ('6010', 'Salaries & Staff Costs', 'expense', 'operating_expense', false, NULL), ('6020', 'Employer Pension', 'expense', 'operating_expense', false, NULL), ('6030', 'Realtor Commissions', 'expense', 'operating_expense', false, NULL),
  ('6100', 'Marketing & Events', 'expense', 'operating_expense', false, NULL), ('6200', 'Rent, Utilities & Office', 'expense', 'operating_expense', false, NULL), ('6210', 'Electricity, Diesel & Utilities', 'expense', 'operating_expense', false, NULL),
  ('6300', 'Transport & Travel', 'expense', 'operating_expense', false, NULL), ('6400', 'Professional & Legal Fees', 'expense', 'operating_expense', false, NULL), ('6500', 'Printing & Stationery', 'expense', 'operating_expense', false, NULL),
  ('6700', 'Depreciation', 'expense', 'operating_expense', false, NULL), ('6800', 'Bank Charges', 'expense', 'operating_expense', false, NULL),
  ('8100', 'Finance Costs (loan interest)', 'expense', 'finance_cost', false, NULL), ('8200', 'Income Tax Expense', 'expense', 'income_tax', false, NULL);

INSERT INTO accounts (company_id, code, name, type)
SELECT c.id, s.code, s.name, s.type FROM companies c CROSS JOIN acct_seed s ON CONFLICT (company_id, code) DO NOTHING;
UPDATE accounts a SET sub_type = s.sub_type, is_control = s.is_control, bank_group = s.bank_group FROM acct_seed s WHERE a.code = s.code AND a.sub_type IS NULL;
-- any other account a company added: a sensible sub-type from its code range
UPDATE accounts SET sub_type = CASE
    WHEN code ~ '^1[0-4]' THEN 'other_current_asset' WHEN code ~ '^1[5-9]' THEN 'fixed_asset' WHEN code ~ '^2[0-4]' THEN 'payable' WHEN code ~ '^2[5-9]' THEN 'loan'
    WHEN code ~ '^3' THEN 'capital' WHEN code ~ '^4' THEN 'other_income' WHEN code ~ '^5' THEN 'cost_of_sales' WHEN code ~ '^8' THEN 'finance_cost' ELSE 'operating_expense' END
 WHERE sub_type IS NULL;
