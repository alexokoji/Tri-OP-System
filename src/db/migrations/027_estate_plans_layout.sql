-- INV-05 plans and prices synced from Tri-Pay, INV-06 survey plan layout map

-- Payment-plan templates are owned by Tri-Pay and arrive as signed events; Tri-OP keeps a read-only copy per estate.
CREATE TABLE estate_plans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  estate_id uuid NOT NULL REFERENCES estates(id),
  plan_ref text NOT NULL,                              -- Tri-Pay template id
  name text NOT NULL,
  months int NOT NULL DEFAULT 0 CHECK (months BETWEEN 0 AND 120),    -- 0 = pay in full
  deposit_pct numeric(5, 2) NOT NULL DEFAULT 0 CHECK (deposit_pct BETWEEN 0 AND 100),
  uplift_pct numeric(6, 2) NOT NULL DEFAULT 0 CHECK (uplift_pct >= 0),
  active boolean NOT NULL DEFAULT true,
  position int NOT NULL DEFAULT 0,
  source text NOT NULL DEFAULT 'tripay',
  synced_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (estate_id, plan_ref)
);
SELECT enable_tenant_rls('estate_plans');

-- Price list per plot size, owned by Tri-Pay. Unsold plots follow it; sales keep the price they were made at.
CREATE TABLE estate_prices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  estate_id uuid NOT NULL REFERENCES estates(id),
  size_sqm numeric(12, 2) NOT NULL CHECK (size_sqm > 0),
  price_kobo bigint NOT NULL CHECK (price_kobo >= 0),
  synced_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (estate_id, size_sqm)
);
SELECT enable_tenant_rls('estate_prices');

ALTER TABLE estates ADD COLUMN IF NOT EXISTS plans_synced_at timestamptz;
ALTER TABLE estates ADD COLUMN IF NOT EXISTS prices_synced_at timestamptz;
ALTER TABLE estates ADD COLUMN IF NOT EXISTS layout_file_id uuid;           -- survey plan image (files service)
ALTER TABLE estates ADD COLUMN IF NOT EXISTS layout_name text;
ALTER TABLE estates ADD COLUMN IF NOT EXISTS layout_uploaded_at timestamptz;
ALTER TABLE estates ADD COLUMN IF NOT EXISTS layout_uploaded_by uuid;

-- Marker position of a plot on the survey plan, in percent of the image width and height
ALTER TABLE plots ADD COLUMN IF NOT EXISTS map_x numeric(5, 2) CHECK (map_x IS NULL OR map_x BETWEEN 0 AND 100);
ALTER TABLE plots ADD COLUMN IF NOT EXISTS map_y numeric(5, 2) CHECK (map_y IS NULL OR map_y BETWEEN 0 AND 100);

-- A sale keeps the plan terms and list price it was made with (old sales keep their original price)
ALTER TABLE sales ADD COLUMN IF NOT EXISTS list_price_kobo bigint;
ALTER TABLE sales ADD COLUMN IF NOT EXISTS plan_months int;
ALTER TABLE sales ADD COLUMN IF NOT EXISTS plan_deposit_pct numeric(5, 2);
ALTER TABLE sales ADD COLUMN IF NOT EXISTS plan_uplift_pct numeric(6, 2);
