-- The main administrator of each company: the first Super Admin. Only this account can permanently delete other users with everything they
-- created, and this account itself can never be deleted.
ALTER TABLE users ADD COLUMN IF NOT EXISTS is_root_admin boolean NOT NULL DEFAULT false;

UPDATE users u SET is_root_admin = true
 WHERE u.id IN (
         SELECT DISTINCT ON (x.company_id) x.id FROM users x
           JOIN user_roles ur ON ur.user_id = x.id JOIN roles r ON r.id = ur.role_id AND r.key = 'super_admin'
          WHERE NOT x.is_service ORDER BY x.company_id, x.created_at ASC, x.id)
   AND NOT EXISTS (SELECT 1 FROM users y WHERE y.company_id = u.company_id AND y.is_root_admin);

CREATE UNIQUE INDEX IF NOT EXISTS users_one_root_admin ON users (company_id) WHERE is_root_admin;
