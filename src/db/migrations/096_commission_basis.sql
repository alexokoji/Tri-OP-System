-- What Tri-Pay reports about how a commission was worked out, so Tri-OP can show the real rate and check it against the policy.
ALTER TABLE commission_payouts ADD COLUMN IF NOT EXISTS kind text;                 -- direct | upline
ALTER TABLE commission_payouts ADD COLUMN IF NOT EXISTS rate_pct numeric(6,2);
ALTER TABLE commission_payouts ADD COLUMN IF NOT EXISTS base_kobo bigint;
ALTER TABLE commission_payouts ADD COLUMN IF NOT EXISTS source_realtor_ref text;   -- for an upline award: the realtor whose sale earned it
ALTER TABLE commission_payouts ADD COLUMN IF NOT EXISTS check_note text;           -- set when the rate differs from the policy
