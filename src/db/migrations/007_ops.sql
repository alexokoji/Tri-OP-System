-- Tasks, projects and operations (M-OPS): replaces Zoho Projects.

CREATE TABLE projects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  code text NOT NULL,
  name text NOT NULL,
  description text,
  owner_id uuid NOT NULL REFERENCES users(id),
  department_id uuid REFERENCES departments(id),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('planning', 'active', 'on_hold', 'completed', 'cancelled')),
  start_date date,
  due_date date,
  budget_kobo bigint CHECK (budget_kobo IS NULL OR budget_kobo >= 0),
  enforce_dependencies boolean NOT NULL DEFAULT false,      -- true: a task cannot start or finish before what it depends on
  linked_type text,                                         -- e.g. an estate or client the project is for
  linked_id text,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz,
  UNIQUE (company_id, code)
);
CREATE INDEX projects_owner_idx ON projects (company_id, owner_id);
SELECT enable_tenant_rls('projects');

CREATE TABLE project_members (
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id),
  company_id uuid NOT NULL REFERENCES companies(id),
  PRIMARY KEY (project_id, user_id)
);
SELECT enable_tenant_rls('project_members');

CREATE TABLE milestones (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name text NOT NULL,
  due_date date,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done')),
  sort_order int NOT NULL DEFAULT 0,
  completed_at timestamptz
);
SELECT enable_tenant_rls('milestones');

CREATE TABLE project_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  name text NOT NULL,
  description text,
  structure jsonb NOT NULL,        -- { milestones: [{ name, offset_days }], tasks: [{ title, milestone, offset_days, duration_days, priority, estimated_minutes, checklist[], depends_on: [index] }] }
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, name)
);
SELECT enable_tenant_rls('project_templates');

ALTER TABLE tasks DROP CONSTRAINT tasks_status_check;
ALTER TABLE tasks ADD CONSTRAINT tasks_status_check CHECK (status IN ('open', 'in_progress', 'in_review', 'blocked', 'done', 'cancelled'));
ALTER TABLE tasks ADD COLUMN project_id uuid REFERENCES projects(id);
ALTER TABLE tasks ADD COLUMN milestone_id uuid REFERENCES milestones(id);
ALTER TABLE tasks ADD COLUMN parent_task_id uuid REFERENCES tasks(id);
ALTER TABLE tasks ADD COLUMN start_date date;
ALTER TABLE tasks ADD COLUMN estimated_minutes int CHECK (estimated_minutes IS NULL OR estimated_minutes >= 0);
ALTER TABLE tasks ADD COLUMN sort_order double precision NOT NULL DEFAULT 0;
ALTER TABLE tasks ADD COLUMN recurring_rule_id uuid;
ALTER TABLE tasks ADD COLUMN reminder_sent_at timestamptz;
CREATE INDEX tasks_project_idx ON tasks (company_id, project_id, status);
CREATE INDEX tasks_parent_idx ON tasks (parent_task_id);
CREATE INDEX tasks_due_idx ON tasks (company_id, due_at) WHERE status IN ('open', 'in_progress', 'in_review', 'blocked');

CREATE TABLE task_followers (
  task_id uuid NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id),
  company_id uuid NOT NULL REFERENCES companies(id),
  PRIMARY KEY (task_id, user_id)
);
SELECT enable_tenant_rls('task_followers');

CREATE TABLE task_comments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  task_id uuid NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  author_id uuid NOT NULL REFERENCES users(id),
  body text NOT NULL,
  mentions uuid[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX task_comments_idx ON task_comments (task_id, created_at);
SELECT enable_tenant_rls('task_comments', 'company_id', 'SELECT, INSERT');

CREATE TABLE task_checklist_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  task_id uuid NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  text text NOT NULL,
  done boolean NOT NULL DEFAULT false,
  done_by uuid REFERENCES users(id),
  done_at timestamptz,
  sort_order int NOT NULL DEFAULT 0
);
CREATE INDEX task_checklist_idx ON task_checklist_items (task_id, sort_order);
SELECT enable_tenant_rls('task_checklist_items');

CREATE TABLE task_attachments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  task_id uuid REFERENCES tasks(id) ON DELETE CASCADE,
  project_id uuid REFERENCES projects(id) ON DELETE CASCADE,
  file_ref text NOT NULL,                                   -- object-storage key or URL
  file_name text NOT NULL,
  mime_type text,
  size_bytes bigint,
  uploaded_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (task_id IS NOT NULL OR project_id IS NOT NULL)
);
SELECT enable_tenant_rls('task_attachments');

CREATE TABLE task_activity (
  id bigserial PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id),
  task_id uuid NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  project_id uuid,
  actor_id uuid,
  action text NOT NULL,
  detail jsonb,
  at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX task_activity_task_idx ON task_activity (task_id, id);
CREATE INDEX task_activity_project_idx ON task_activity (project_id, id);
SELECT enable_tenant_rls('task_activity', 'company_id', 'SELECT, INSERT');

CREATE TABLE task_dependencies (
  task_id uuid NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  depends_on_id uuid NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  company_id uuid NOT NULL REFERENCES companies(id),
  PRIMARY KEY (task_id, depends_on_id),
  CHECK (task_id <> depends_on_id)
);
SELECT enable_tenant_rls('task_dependencies');

CREATE TABLE project_comments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  parent_id uuid REFERENCES project_comments(id),
  author_id uuid NOT NULL REFERENCES users(id),
  body text NOT NULL,
  mentions uuid[] NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX project_comments_idx ON project_comments (project_id, created_at);
SELECT enable_tenant_rls('project_comments', 'company_id', 'SELECT, INSERT');

CREATE TABLE saved_views (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  user_id uuid NOT NULL REFERENCES users(id),
  name text NOT NULL,
  filters jsonb NOT NULL,
  shared boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, name)
);
SELECT enable_tenant_rls('saved_views');

CREATE TABLE recurring_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  title text NOT NULL,
  description text,
  assignee_id uuid REFERENCES users(id),
  project_id uuid REFERENCES projects(id),
  priority text NOT NULL DEFAULT 'normal' CHECK (priority IN ('low', 'normal', 'high', 'urgent')),
  recurrence jsonb NOT NULL,        -- { freq: daily|weekly|monthly, interval, weekdays[], day_of_month, time: 'HH:MM', starts_on }
  due_after_hours int NOT NULL DEFAULT 24,
  checklist jsonb NOT NULL DEFAULT '[]',
  next_run_at timestamptz NOT NULL,
  last_run_at timestamptz,
  active boolean NOT NULL DEFAULT true,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
SELECT enable_tenant_rls('recurring_rules');

CREATE TABLE timesheets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  user_id uuid NOT NULL REFERENCES users(id),
  week_start date NOT NULL,                                  -- the Monday
  status text NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted', 'approved', 'rejected')),
  total_minutes int NOT NULL,
  approval_request_id uuid,
  submitted_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, week_start)
);
SELECT enable_tenant_rls('timesheets');

CREATE TABLE time_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  user_id uuid NOT NULL REFERENCES users(id),
  task_id uuid REFERENCES tasks(id),
  project_id uuid REFERENCES projects(id),
  work_date date NOT NULL,
  minutes int CHECK (minutes IS NULL OR minutes > 0),       -- null while a timer is running
  running_since timestamptz,
  note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((minutes IS NOT NULL AND running_since IS NULL) OR (minutes IS NULL AND running_since IS NOT NULL))
);
CREATE UNIQUE INDEX time_entries_one_timer ON time_entries (user_id) WHERE running_since IS NOT NULL;
CREATE INDEX time_entries_user_idx ON time_entries (company_id, user_id, work_date);
CREATE INDEX time_entries_task_idx ON time_entries (task_id);
SELECT enable_tenant_rls('time_entries');

CREATE TABLE issues (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  project_id uuid NOT NULL REFERENCES projects(id),
  title text NOT NULL,
  description text,
  severity text NOT NULL DEFAULT 'medium' CHECK (severity IN ('low', 'medium', 'high', 'critical')),
  owner_id uuid REFERENCES users(id),
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'resolved', 'closed')),
  resolution text,
  reported_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz
);
CREATE INDEX issues_project_idx ON issues (project_id, status);
SELECT enable_tenant_rls('issues');
