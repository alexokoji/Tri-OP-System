-- Suppliers become their own permission group (Admin → Roles → Suppliers). The supplier approval step is for anyone whose role
-- grants "approve suppliers": Finance by default, and the executives when the finance officer is away.
-- Only the untouched default chain is changed; a chain an administrator has edited is left alone.
UPDATE approval_chains
   SET steps = '[{"name":"Finance review","role":"finance_officer","perm":"suppliers.approve"}]'::jsonb
 WHERE doc_type = 'vendor'
   AND steps = '[{"name":"Finance review","role":"finance_officer"}]'::jsonb;

-- Starting grants, taken from what each role could already do, so nobody loses access to the supplier list or the supplier forms:
-- see accounting -> see suppliers; enter accounting records -> add and edit suppliers; post -> suspend and reinstate; raise a requisition -> propose a supplier.
INSERT INTO role_permissions (role_id, company_id, module, action, scope)
SELECT role_id, company_id, 'suppliers', 'view', scope FROM role_permissions WHERE module = 'accounting' AND action = 'view'
ON CONFLICT DO NOTHING;
INSERT INTO role_permissions (role_id, company_id, module, action, scope)
SELECT role_id, company_id, 'suppliers', a.action, scope FROM role_permissions CROSS JOIN (VALUES ('create'), ('edit')) AS a(action) WHERE module = 'accounting' AND role_permissions.action = 'create'
ON CONFLICT DO NOTHING;
INSERT INTO role_permissions (role_id, company_id, module, action, scope)
SELECT role_id, company_id, 'suppliers', 'suspend', scope FROM role_permissions WHERE module = 'accounting' AND action = 'post'
ON CONFLICT DO NOTHING;
INSERT INTO role_permissions (role_id, company_id, module, action, scope)
SELECT role_id, company_id, 'suppliers', 'propose', scope FROM role_permissions WHERE module = 'requisitions' AND action = 'create'
ON CONFLICT DO NOTHING;
-- Finance deletes (a supplier nobody has been billed by); Finance and the executives approve.
INSERT INTO role_permissions (role_id, company_id, module, action, scope)
SELECT r.id, r.company_id, 'suppliers', a.action, 'company' FROM roles r
  CROSS JOIN (VALUES ('view'), ('approve')) AS a(action) WHERE r.key IN ('company_executive', 'group_executive')
ON CONFLICT DO NOTHING;
INSERT INTO role_permissions (role_id, company_id, module, action, scope)
SELECT r.id, r.company_id, 'suppliers', a.action, 'company' FROM roles r
  CROSS JOIN (VALUES ('view'), ('create'), ('edit'), ('delete'), ('approve'), ('suspend')) AS a(action) WHERE r.key = 'finance_officer'
ON CONFLICT DO NOTHING;
INSERT INTO role_permissions (role_id, company_id, module, action, scope)
SELECT r.id, r.company_id, 'suppliers', 'delete', 'company' FROM roles r WHERE r.key = 'super_admin'
ON CONFLICT DO NOTHING;
