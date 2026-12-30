-- Workspace (Zoho WorkDrive): who may open which folders. Tri-OP connects one Zoho account for the company, so Zoho cannot tell people apart;
-- these rules do. A folder with rules is open only to the roles, departments and people listed (at the level given), and everything inside it follows
-- the same rules unless a folder inside has its own. A folder with no rules anywhere above it follows the Workspace permission of each role.
CREATE TABLE workspace_access (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  folder_id text NOT NULL,                              -- Zoho's id of the folder
  folder_name text NOT NULL,                            -- kept for the list of rules
  kind text NOT NULL CHECK (kind IN ('role', 'department', 'user')),
  target_id text NOT NULL,                              -- a role key, a department id or a user id
  level text NOT NULL CHECK (level IN ('view', 'upload', 'manage')),
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, folder_id, kind, target_id)
);
CREATE INDEX workspace_access_folder_idx ON workspace_access (company_id, folder_id);
SELECT enable_tenant_rls('workspace_access');
