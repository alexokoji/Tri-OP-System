-- Payment vouchers (specification 9.3 and rule 10): every payment to a supplier carries a PV number, from the same series as bank payments.
ALTER TABLE bill_payments ADD COLUMN IF NOT EXISTS voucher_no text;
CREATE UNIQUE INDEX IF NOT EXISTS bill_payments_voucher_key ON bill_payments (company_id, voucher_no) WHERE voucher_no IS NOT NULL;
