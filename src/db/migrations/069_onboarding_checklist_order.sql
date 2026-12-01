-- Realtor onboarding checklist, in the order the work is done:
--   Physical onboarding, Form B, CBT #1, CBT #2, CBT #3, Site tour, Documents verification, Form C  -> ready for induction.
-- The old "CBT" and "Online CBT" become CBT #1 and CBT #2, the three document items become one Documents verification,
-- and each CBT event now says which CBT it is so attendance ticks the right item.

ALTER TABLE realtor_events ADD COLUMN IF NOT EXISTS cbt_no smallint CHECK (cbt_no IN (1, 2, 3));
UPDATE realtor_events SET cbt_no = 1 WHERE kind = 'cbt' AND cbt_no IS NULL;

UPDATE onboarding_items SET item_key = 'cbt_1' WHERE item_key = 'cbt';
UPDATE onboarding_items SET item_key = 'cbt_2' WHERE item_key = 'online_cbt';

-- Documents verification is done when photo, ID and proof of address were all done (on the date the last one was).
INSERT INTO onboarding_items (realtor_id, company_id, item_key, done_on, done_by, note)
SELECT realtor_id, company_id, 'documents_verification',
       CASE WHEN count(*) FILTER (WHERE done_on IS NOT NULL) = 3 THEN max(done_on) END,
       CASE WHEN count(*) FILTER (WHERE done_on IS NOT NULL) = 3 THEN (array_agg(done_by ORDER BY done_on DESC))[1] END,
       CASE WHEN count(*) FILTER (WHERE done_on IS NOT NULL) = 3 THEN 'Photo, ID and proof of address were all done' END
  FROM onboarding_items WHERE item_key IN ('doc_photo', 'doc_id', 'doc_address')
 GROUP BY realtor_id, company_id
ON CONFLICT (realtor_id, item_key) DO NOTHING;
DELETE FROM onboarding_items WHERE item_key IN ('doc_photo', 'doc_id', 'doc_address');

-- Every realtor gets the two new rows.
INSERT INTO onboarding_items (realtor_id, company_id, item_key)
SELECT r.id, r.company_id, k.key FROM realtors r CROSS JOIN (VALUES ('cbt_3'), ('documents_verification')) AS k(key)
ON CONFLICT (realtor_id, item_key) DO NOTHING;

-- Realtors who already finished onboarding (inducted, or induction requested) did so under the old list: the new items count as done for them.
UPDATE onboarding_items i SET done_on = coalesce(r.inducted_at::date, r.created_at::date), note = 'Added to the checklist later; this realtor had already finished onboarding'
  FROM realtors r
 WHERE i.realtor_id = r.id AND i.item_key IN ('cbt_3', 'documents_verification') AND i.done_on IS NULL
   AND (r.inducted_at IS NOT NULL OR r.induction_requested_at IS NOT NULL);

-- Someone who was ready for induction but now lacks a new item goes back to onboarding, with the reason on record.
WITH moved AS (
  UPDATE realtors r SET stage = 'onboarding'
   WHERE r.stage = 'ready_for_induction' AND r.induction_requested_at IS NULL
     AND EXISTS (SELECT 1 FROM onboarding_items i WHERE i.realtor_id = r.id AND i.done_on IS NULL)
  RETURNING r.id, r.company_id)
INSERT INTO realtor_stage_history (company_id, realtor_id, from_stage, to_stage, reason)
SELECT company_id, id, 'ready_for_induction', 'onboarding', 'Checklist updated: CBT #3 and Documents verification are now required' FROM moved;
