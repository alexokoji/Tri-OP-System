-- The estate inventory the accountant keeps in his sheet: what the landlord is paid per plot (base price), the agent fee on top, who the landlord is,
-- and a place to record the land remittances paid (account 2070, tagged to the estate).
ALTER TABLE estates ADD COLUMN IF NOT EXISTS base_price_kobo bigint CHECK (base_price_kobo IS NULL OR base_price_kobo >= 0);
ALTER TABLE estates ADD COLUMN IF NOT EXISTS agent_fee_kobo bigint CHECK (agent_fee_kobo IS NULL OR agent_fee_kobo >= 0);
ALTER TABLE estates ADD COLUMN IF NOT EXISTS landlord_name text;

INSERT INTO accounts (company_id, code, name, type, sub_type, is_control)
SELECT c.id, '2070', 'Landlord Payable – Land Remittances', 'liability', 'payable', false FROM companies c
 WHERE NOT EXISTS (SELECT 1 FROM accounts a WHERE a.company_id = c.id AND a.code = '2070');
