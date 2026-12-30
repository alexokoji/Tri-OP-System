-- Leads that arrive from a landing-page form in steps (the same lead is sent up to four times as the person moves through the form):
-- form_ref is the form's own id for the lead, so a later step updates the same lead instead of creating another.
ALTER TABLE leads ADD COLUMN form_ref text;
ALTER TABLE leads ADD COLUMN intake jsonb;            -- the answers: lives, pay, ready, time, completed
ALTER TABLE leads ADD COLUMN score smallint;
ALTER TABLE leads ADD COLUMN tier text;               -- HOT, WARM, COLD or Incomplete
CREATE UNIQUE INDEX leads_form_ref_idx ON leads (company_id, form_ref) WHERE form_ref IS NOT NULL;
CREATE INDEX leads_tier_idx ON leads (company_id, tier) WHERE tier IS NOT NULL;
