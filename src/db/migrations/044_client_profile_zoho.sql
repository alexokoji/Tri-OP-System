-- Client records carry a fuller profile (personal details, identification, next of kin). The identification numbers are kept encrypted.
ALTER TABLE clients ADD COLUMN IF NOT EXISTS profile jsonb NOT NULL DEFAULT '{}';

-- Calls in chat now use Zoho Meeting. A person can keep their own meeting room link, so starting a call posts it with one click.
ALTER TABLE users ADD COLUMN IF NOT EXISTS meeting_url text;
ALTER TABLE chat_calls DROP CONSTRAINT IF EXISTS chat_calls_provider_check;
ALTER TABLE chat_calls ADD CONSTRAINT chat_calls_provider_check CHECK (provider IN ('google', 'zoho', 'manual'));
