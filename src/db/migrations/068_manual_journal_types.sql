-- Manual journals (specification 7.2): a reference, drafts, and the Normal / Recurring / Reversing types.
ALTER TABLE manual_journals DROP CONSTRAINT IF EXISTS manual_journals_status_check;
ALTER TABLE manual_journals ADD CONSTRAINT manual_journals_status_check CHECK (status IN ('draft', 'pending', 'posted', 'rejected', 'returned'));
ALTER TABLE manual_journals
  ADD COLUMN IF NOT EXISTS reference text,
  ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'normal' CHECK (kind IN ('normal', 'recurring', 'reversing')),
  ADD COLUMN IF NOT EXISTS repeat_until date,
  ADD COLUMN IF NOT EXISTS reverse_on date,
  ADD COLUMN IF NOT EXISTS reversed_journal_id uuid;
