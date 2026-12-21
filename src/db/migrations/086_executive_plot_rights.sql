-- The MD and COO (Group Executive and Company Executive) can add, edit and delete estates and plots, not only look at them.
-- Added to what they already have; nothing is taken away from any role.
INSERT INTO role_permissions (role_id, company_id, module, action, scope)
SELECT r.id, r.company_id, 'inventory', a.action, 'company' FROM roles r
  CROSS JOIN (VALUES ('create'), ('edit'), ('delete')) AS a(action) WHERE r.key IN ('company_executive', 'group_executive')
ON CONFLICT DO NOTHING;
