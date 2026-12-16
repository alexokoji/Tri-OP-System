-- Suppliers entered by a finance officer are approved on entry (Finance is the approver). Ones already waiting that a finance officer entered themselves were stuck, because nobody may approve what they raised.
UPDATE approval_requests ar SET status = 'approved', decided_at = now()
 WHERE ar.doc_type = 'vendor' AND ar.status = 'pending'
   AND jsonb_array_length(ar.steps::jsonb) = 1 AND ar.steps::jsonb -> 0 ->> 'role' = 'finance_officer'
   AND EXISTS (SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = ar.requested_by AND r.key = 'finance_officer');
UPDATE vendors v SET status = 'approved', approved_at = now(), updated_at = now()
 WHERE v.status = 'pending'
   AND EXISTS (SELECT 1 FROM approval_requests ar WHERE ar.doc_type = 'vendor' AND ar.doc_id = v.id::text AND ar.status = 'approved' AND ar.decided_at > now() - interval '1 minute');
