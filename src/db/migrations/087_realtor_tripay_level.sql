-- The performance level (1, 2 or 3) Tri-Pay works out for a realtor from their sales. Tri-Pay decides it; Tri-OP keeps the number it is told.
ALTER TABLE realtors ADD COLUMN IF NOT EXISTS tripay_level smallint CHECK (tripay_level BETWEEN 1 AND 3);
