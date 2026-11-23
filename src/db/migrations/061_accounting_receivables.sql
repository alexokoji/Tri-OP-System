-- Accounting step 3 (specification section 10): money received before a plot is allocated is held as a customer deposit (2030) until the sale is recognised.

ALTER TABLE plots ADD COLUMN IF NOT EXISTS cost_kobo bigint CHECK (cost_kobo IS NULL OR cost_kobo >= 0);

ALTER TABLE sales ADD COLUMN IF NOT EXISTS recognised_at timestamptz;                       -- when the sale became income (null: still only deposits)
ALTER TABLE sales ADD COLUMN IF NOT EXISTS deposits_held_kobo bigint NOT NULL DEFAULT 0 CHECK (deposits_held_kobo >= 0);
ALTER TABLE sales ADD COLUMN IF NOT EXISTS commission_pct numeric(5,2) CHECK (commission_pct IS NULL OR (commission_pct >= 0 AND commission_pct <= 100));
ALTER TABLE sales ADD COLUMN IF NOT EXISTS commission_accrued_kobo bigint NOT NULL DEFAULT 0;
ALTER TABLE sales ADD COLUMN IF NOT EXISTS commission_released_kobo bigint NOT NULL DEFAULT 0;
ALTER TABLE sales ADD COLUMN IF NOT EXISTS cost_posted_kobo bigint NOT NULL DEFAULT 0;
-- every sale made so far was recognised when it was booked
UPDATE sales SET recognised_at = created_at WHERE recognised_at IS NULL;

ALTER TABLE client_payments ADD COLUMN IF NOT EXISTS bank_code text;                         -- the bank account it entered
ALTER TABLE client_payments ADD COLUMN IF NOT EXISTS bank_reference text;
ALTER TABLE client_payments ADD COLUMN IF NOT EXISTS held_as_deposit boolean NOT NULL DEFAULT false;
ALTER TABLE client_payments ADD COLUMN IF NOT EXISTS recorded_by uuid REFERENCES users(id);
