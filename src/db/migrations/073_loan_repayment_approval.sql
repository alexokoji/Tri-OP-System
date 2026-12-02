-- A loan repayment moves money out of a bank, so a second person approves it before it is posted (specification 14, rules 6 and 7).
ALTER TABLE loan_installments
  ADD COLUMN repay_status text CHECK (repay_status IN ('pending', 'rejected', 'returned')),
  ADD COLUMN repay_date date,
  ADD COLUMN repay_from_code text,
  ADD COLUMN repay_by uuid REFERENCES users(id),
  ADD COLUMN repay_request_id uuid;
