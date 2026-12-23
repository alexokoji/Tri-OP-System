-- Each estate has the initial deposit every buyer pays first (a percentage of the plots' price); the installment plan spreads the rest.
ALTER TABLE estates ADD COLUMN IF NOT EXISTS initial_deposit_pct numeric(5,2) CHECK (initial_deposit_pct IS NULL OR (initial_deposit_pct >= 0 AND initial_deposit_pct <= 100));
