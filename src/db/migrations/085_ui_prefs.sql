-- Each person arranges their own menu (order of the icon bar, what sits under "More"); the picture on top of a module is set by the company.
ALTER TABLE users ADD COLUMN IF NOT EXISTS ui_prefs jsonb NOT NULL DEFAULT '{}';
