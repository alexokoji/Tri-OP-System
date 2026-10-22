-- Platform: data administration (PLT-06): import runs, migration staging, merges, backups, soft delete.

-- Soft delete (the recycle bin). The areas that own these tables add the same columns and hide deleted rows in their lists.
ALTER TABLE clients ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
ALTER TABLE clients ADD COLUMN IF NOT EXISTS deleted_by uuid;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
ALTER TABLE leads ADD COLUMN IF NOT EXISTS deleted_by uuid;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS deleted_at timestamptz;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS deleted_by uuid;

CREATE TABLE data_import_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  kind text NOT NULL,                           -- clients, leads, estates, plots, migration.plots, migration.sales, migration.realtors
  mode text NOT NULL CHECK (mode IN ('dry_run', 'commit')),
  filename text,
  status text NOT NULL CHECK (status IN ('checked', 'imported', 'failed', 'refused')),
  total_rows int NOT NULL DEFAULT 0,
  ok_rows int NOT NULL DEFAULT 0,
  error_rows int NOT NULL DEFAULT 0,
  created_count int NOT NULL DEFAULT 0,
  updated_count int NOT NULL DEFAULT 0,
  skipped_count int NOT NULL DEFAULT 0,
  report jsonb NOT NULL DEFAULT '{}',
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX data_import_runs_idx ON data_import_runs (company_id, created_at DESC);
SELECT enable_tenant_rls('data_import_runs');

-- What the Land Allocation Database says about each plot: owner, price sold, documentation status.
-- Kept so the Client Payment Tracker can be matched against it and the reconciliation report can list the differences.
CREATE TABLE migration_plot_claims (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  plot_id uuid NOT NULL REFERENCES plots(id),
  sheet_status text NOT NULL,                   -- available, reserved, sold
  owner_name text,
  price_sold_kobo bigint,
  documentation_status text,
  matched_sale_id uuid,
  run_id uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, plot_id)
);
SELECT enable_tenant_rls('migration_plot_claims');

CREATE TABLE client_merges (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  kept_client_id uuid NOT NULL,
  merged_client_id uuid NOT NULL,
  merged_snapshot jsonb NOT NULL,
  moved jsonb NOT NULL DEFAULT '{}',            -- table -> number of rows moved to the kept client
  reason text,
  merged_by uuid,
  merged_at timestamptz NOT NULL DEFAULT now()
);
SELECT enable_tenant_rls('client_merges');

CREATE TABLE data_exports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  kind text NOT NULL,                           -- snapshot, table
  entity text,
  row_counts jsonb NOT NULL DEFAULT '{}',
  bytes bigint NOT NULL DEFAULT 0,
  sha256 text,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);
SELECT enable_tenant_rls('data_exports');
