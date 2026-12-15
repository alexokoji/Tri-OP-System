-- Form builder, phase 3: quiz scores kept with each response (branding, pages, WhatsApp and the readable link live in the form's own settings and fields).
ALTER TABLE form_submissions ADD COLUMN IF NOT EXISTS score numeric;
ALTER TABLE form_submissions ADD COLUMN IF NOT EXISTS max_score numeric;

-- A form's link word is shared by every company on the site, so whether one is taken has to be answered across companies (the caller only sees its own rows).
CREATE OR REPLACE FUNCTION form_slug_taken(s text, except_id uuid) RETURNS boolean AS $$
  SELECT EXISTS (SELECT 1 FROM forms WHERE slug = s AND (except_id IS NULL OR id <> except_id));
$$ LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public;
