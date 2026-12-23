-- What Tri-OP reads from Tri-Pay's API (payments, purchases), kept as received so nothing is lost.
CREATE TABLE tripay_pulled (
  id bigserial PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id),
  kind text NOT NULL,                 -- payment | purchase
  external_id text NOT NULL,
  status text,
  bucket text NOT NULL DEFAULT 'other' CHECK (bucket IN ('awaiting', 'paid', 'failed', 'other')),
  amount_kobo bigint,
  ref text,                           -- the sale / purchase reference Tri-Pay uses
  occurred_at timestamptz,
  raw jsonb NOT NULL,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  pulled_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, kind, external_id)
);
CREATE INDEX tripay_pulled_bucket_idx ON tripay_pulled (company_id, kind, bucket);
SELECT enable_tenant_rls('tripay_pulled');
