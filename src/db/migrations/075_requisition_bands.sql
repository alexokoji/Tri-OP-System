-- Requisition approval bands of specification 8.1 (up to 200,000: Head of Department, Accountant; up to 1,000,000: plus Head of Operations; above: plus Managing Director).
-- Only a company that still has the old built-in bands (Finance review, then Executive approval) is moved; a company that set its own bands keeps them.
DO $$
DECLARE c record;
BEGIN
  FOR c IN
    SELECT DISTINCT company_id FROM approval_chains ch
     WHERE doc_type = 'expense_requisition'
       AND NOT EXISTS (SELECT 1 FROM approval_chains x WHERE x.company_id = ch.company_id AND x.doc_type = 'expense_requisition'
                          AND EXISTS (SELECT 1 FROM jsonb_array_elements(x.steps) s WHERE s->>'name' NOT IN ('Finance review', 'Executive approval')))
  LOOP
    DELETE FROM approval_chains WHERE company_id = c.company_id AND doc_type = 'expense_requisition';
    INSERT INTO approval_chains (company_id, doc_type, min_amount_kobo, max_amount_kobo, steps) VALUES
      (c.company_id, 'expense_requisition', 0, 20000001, '[{"name":"Head of Department","line_manager":true,"role":"head_of_department"},{"name":"Accountant","role":"finance_officer"}]'),
      (c.company_id, 'expense_requisition', 20000001, 100000001, '[{"name":"Head of Department","line_manager":true,"role":"head_of_department"},{"name":"Accountant","role":"finance_officer"},{"name":"Head of Operations","role":"operations_director"}]'),
      (c.company_id, 'expense_requisition', 100000001, NULL, '[{"name":"Head of Department","line_manager":true,"role":"head_of_department"},{"name":"Accountant","role":"finance_officer"},{"name":"Managing Director","role":"company_executive"}]');
  END LOOP;
END $$;
