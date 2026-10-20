-- Campaign spend to date: the budget is the plan, cost per recruit uses what was actually spent.
ALTER TABLE consultant_campaigns ADD COLUMN spend_kobo bigint NOT NULL DEFAULT 0 CHECK (spend_kobo >= 0);
