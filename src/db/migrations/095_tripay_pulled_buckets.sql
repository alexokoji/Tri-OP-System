-- More kinds of record are read from Tri-Pay (checkouts, commissions, realtors, plans, events, instalments), so the groups widen.
ALTER TABLE tripay_pulled DROP CONSTRAINT IF EXISTS tripay_pulled_bucket_check;
ALTER TABLE tripay_pulled ADD CONSTRAINT tripay_pulled_bucket_check CHECK (bucket IN ('awaiting', 'in_progress', 'overdue', 'paid', 'failed', 'other'));
