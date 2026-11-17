-- Integration API for Tri-Pay and the Triconna website: scoped API keys, and outgoing webhooks with a delivery log.
CREATE TABLE api_keys (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  name text NOT NULL,
  prefix text NOT NULL,                                  -- the first characters, shown so people can tell keys apart
  key_hash text NOT NULL UNIQUE,                         -- sha-256 of the key; the key itself is shown once and never stored
  scopes text[] NOT NULL,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz,
  last_used_at timestamptz,
  use_count bigint NOT NULL DEFAULT 0,
  revoked_at timestamptz,
  revoked_by uuid
);
SELECT enable_tenant_rls('api_keys');

-- A write sent with an Idempotency-Key header is done once; sending it again returns the first answer.
CREATE TABLE api_idempotency (
  key_id uuid NOT NULL REFERENCES api_keys(id) ON DELETE CASCADE,
  company_id uuid NOT NULL REFERENCES companies(id),
  idem_key text NOT NULL,
  status int NOT NULL,
  body jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (key_id, idem_key)
);
SELECT enable_tenant_rls('api_idempotency');

CREATE TABLE webhook_endpoints (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  name text NOT NULL,
  url text NOT NULL,
  secret_enc text NOT NULL,                              -- the signing secret, encrypted
  events text[] NOT NULL,                                -- event types, 'estate.*' style groups, or '*'
  active boolean NOT NULL DEFAULT true,
  disabled_reason text,
  consecutive_failures int NOT NULL DEFAULT 0,
  last_success_at timestamptz,
  last_failure_at timestamptz,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);
SELECT enable_tenant_rls('webhook_endpoints');

CREATE TABLE webhook_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  endpoint_id uuid NOT NULL REFERENCES webhook_endpoints(id),
  event_id uuid NOT NULL,                                -- the same for every endpoint that gets this event
  event_type text NOT NULL,
  payload jsonb NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'delivered', 'failed')),
  attempts int NOT NULL DEFAULT 0,
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  last_status_code int,
  last_error text,
  duration_ms int,
  created_at timestamptz NOT NULL DEFAULT now(),
  delivered_at timestamptz
);
CREATE INDEX webhook_deliveries_due_idx ON webhook_deliveries (status, next_attempt_at);
CREATE INDEX webhook_deliveries_endpoint_idx ON webhook_deliveries (company_id, endpoint_id, created_at DESC);
SELECT enable_tenant_rls('webhook_deliveries');
