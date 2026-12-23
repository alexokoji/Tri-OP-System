-- The initial deposit chosen on the sale form travels with the subscription to Tri-Pay's checkout.
ALTER TABLE site_inspections ADD COLUMN IF NOT EXISTS initial_deposit_pct numeric(5,2);
ALTER TABLE site_inspections ADD COLUMN IF NOT EXISTS initial_deposit_kobo bigint;
