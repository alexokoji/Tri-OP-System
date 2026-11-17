-- What the website shows about an estate, kept with the estate so it is entered once and fed to the site through the API.
ALTER TABLE estates ADD COLUMN IF NOT EXISTS description text;
ALTER TABLE estates ADD COLUMN IF NOT EXISTS promo text;                         -- e.g. "First 10 plots at a special price"
ALTER TABLE estates ADD COLUMN IF NOT EXISTS inspection_schedule text;           -- e.g. "Saturdays, 10am"
ALTER TABLE estates ADD COLUMN IF NOT EXISTS title_type text;                    -- the estate's main title document
ALTER TABLE estates ADD COLUMN IF NOT EXISTS initial_deposit_kobo bigint;
ALTER TABLE estates ADD COLUMN IF NOT EXISTS website_visible boolean NOT NULL DEFAULT true;
ALTER TABLE estates ADD COLUMN IF NOT EXISTS gallery jsonb NOT NULL DEFAULT '[]';   -- [{ file_id, caption }] flyer and site photos
