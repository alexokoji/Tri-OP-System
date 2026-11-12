-- HR announcements can go to named people instead of the whole company or one department.
-- recipient_ids null = company or department as before; otherwise only these users (and the publisher) can see it.
ALTER TABLE announcements ADD COLUMN IF NOT EXISTS recipient_ids uuid[];
