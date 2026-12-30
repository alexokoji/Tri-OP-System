-- Ad platforms: what each platform reports for a campaign (impressions, reach, clicks, spend, leads it counted), by day. Meta (Facebook and Instagram)
-- is read straight from Meta's API; other platforms come in by CSV or by hand. Spend that comes in from a platform is also kept in mkt_spend so every
-- cost figure (cost per lead, return on spend) has one source.
ALTER TABLE mkt_campaigns ADD COLUMN external_ids jsonb NOT NULL DEFAULT '{}'::jsonb;      -- { "meta": ["<meta campaign id>", ...] }
ALTER TABLE mkt_spend ADD COLUMN source text NOT NULL DEFAULT 'manual';
CREATE UNIQUE INDEX mkt_spend_ref_idx ON mkt_spend (company_id, reference) WHERE source <> 'manual';

CREATE TABLE mkt_ad_stats (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  campaign_id uuid REFERENCES mkt_campaigns(id) ON DELETE SET NULL,
  platform text NOT NULL,                          -- facebook, instagram, audience_network, messenger, google, tiktok, x ...
  day date NOT NULL,
  impressions bigint NOT NULL DEFAULT 0,
  reach bigint NOT NULL DEFAULT 0,
  clicks bigint NOT NULL DEFAULT 0,
  spend_kobo bigint NOT NULL DEFAULT 0,
  leads int NOT NULL DEFAULT 0,                    -- leads the platform says it generated
  ext_campaign_id text,                            -- the platform's own id for the campaign
  ext_campaign_name text,
  source text NOT NULL DEFAULT 'manual' CHECK (source IN ('meta', 'csv', 'manual')),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX mkt_ad_stats_key ON mkt_ad_stats (company_id, source, platform, day, coalesce(ext_campaign_id, ''), coalesce(campaign_id::text, ''));
CREATE INDEX mkt_ad_stats_campaign_idx ON mkt_ad_stats (company_id, campaign_id, day);
SELECT enable_tenant_rls('mkt_ad_stats');
