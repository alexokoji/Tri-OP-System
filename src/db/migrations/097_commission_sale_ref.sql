-- The sale or purchase reference exactly as Tri-Pay sent it, so the commissions of one sale (the realtor's and the upline's) can be matched even before Tri-OP holds the sale.
ALTER TABLE commission_payouts ADD COLUMN IF NOT EXISTS sale_ref text;
