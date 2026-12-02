-- Accounts are added by kind (Operations, Development, Savings, Investment, Income, Expense); the code is made by the system.
-- A sub-type is a name the accountant adds from the form (category), kept per account.
ALTER TABLE accounts DROP CONSTRAINT IF EXISTS accounts_bank_group_check;
ALTER TABLE accounts ADD CONSTRAINT accounts_bank_group_check CHECK (bank_group IS NULL OR bank_group IN ('operations', 'development', 'savings'));
ALTER TABLE accounts ADD COLUMN IF NOT EXISTS category text;

-- Requisitions and claims can be put In Progress by the accountant before they are disbursed.
ALTER TABLE expense_requisitions DROP CONSTRAINT IF EXISTS expense_requisitions_status_check;
ALTER TABLE expense_requisitions ADD CONSTRAINT expense_requisitions_status_check CHECK (status IN ('pending', 'approved', 'in_progress', 'rejected', 'returned', 'paid', 'retired'));
ALTER TABLE expense_claims DROP CONSTRAINT IF EXISTS expense_claims_status_check;
ALTER TABLE expense_claims ADD CONSTRAINT expense_claims_status_check CHECK (status IN ('pending', 'approved', 'in_progress', 'rejected', 'returned', 'paid'));
ALTER TABLE expense_claims ADD COLUMN IF NOT EXISTS reject_reason text;
ALTER TABLE expense_requisitions ADD COLUMN IF NOT EXISTS reject_reason text;

-- Proof of payment is a label of its own, added after a requisition or claim is disbursed.
ALTER TABLE acc_attachments DROP CONSTRAINT IF EXISTS acc_attachments_label_check;
ALTER TABLE acc_attachments ADD CONSTRAINT acc_attachments_label_check CHECK (label IN ('receipt', 'invoice', 'quotation', 'teller', 'transfer_confirmation', 'pos_slip', 'payment_proof', 'photo', 'other'));
ALTER TABLE receipts DROP CONSTRAINT IF EXISTS receipts_label_check;
ALTER TABLE receipts ADD CONSTRAINT receipts_label_check CHECK (label IN ('receipt', 'invoice', 'quotation', 'teller', 'transfer_confirmation', 'pos_slip', 'payment_proof', 'photo', 'other'));
