-- Ad creatives: the video, graphic or carousel an ad runs with. Each creative gets its own tracking links (one per place it is posted), so clicks and leads
-- can be compared creative by creative and the weak ones switched off. Tracking links can also belong to a realtor recruitment campaign (TARP), where the
-- "lead" is a realtor who registers.
CREATE TABLE mkt_creatives (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  campaign_id uuid REFERENCES mkt_campaigns(id) ON DELETE CASCADE,
  recruit_campaign_id uuid REFERENCES consultant_campaigns(id) ON DELETE CASCADE,
  name text NOT NULL,
  type text NOT NULL DEFAULT 'video' CHECK (type IN ('video', 'reel', 'graphic', 'carousel', 'story', 'text', 'audio', 'other')),
  notes text,
  active boolean NOT NULL DEFAULT true,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (campaign_id IS NOT NULL OR recruit_campaign_id IS NOT NULL)
);
CREATE INDEX mkt_creatives_idx ON mkt_creatives (company_id, campaign_id);
SELECT enable_tenant_rls('mkt_creatives');

ALTER TABLE mkt_links ALTER COLUMN campaign_id DROP NOT NULL;
ALTER TABLE mkt_links ADD COLUMN creative_id uuid REFERENCES mkt_creatives(id) ON DELETE SET NULL;
ALTER TABLE mkt_links ADD COLUMN recruit_campaign_id uuid REFERENCES consultant_campaigns(id) ON DELETE CASCADE;
ALTER TABLE mkt_links ADD CONSTRAINT mkt_links_owner CHECK (campaign_id IS NOT NULL OR recruit_campaign_id IS NOT NULL);
CREATE INDEX mkt_links_creative_idx ON mkt_links (company_id, creative_id);

ALTER TABLE realtors ADD COLUMN link_id uuid REFERENCES mkt_links(id) ON DELETE SET NULL;      -- the tracking link a recruit came through
