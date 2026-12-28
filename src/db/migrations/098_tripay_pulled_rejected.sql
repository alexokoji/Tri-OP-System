-- A payment whose receipt Tri-Pay rejected waits for a replacement receipt: its own group, apart from failed payments.
ALTER TABLE tripay_pulled DROP CONSTRAINT IF EXISTS tripay_pulled_bucket_check;
ALTER TABLE tripay_pulled ADD CONSTRAINT tripay_pulled_bucket_check CHECK (bucket IN ('awaiting', 'in_progress', 'overdue', 'paid', 'failed', 'rejected', 'other'));
