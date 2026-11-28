-- Budgets (set by an executive or requested by a department) are approved by the accountant, in one step.
UPDATE approval_chains
   SET steps = '[{"name":"Accountant approval","role":"finance_officer"}]'::jsonb
 WHERE doc_type = 'budget_change'
   AND steps::text LIKE '%Finance review%' AND steps::text LIKE '%Executive approval%';
