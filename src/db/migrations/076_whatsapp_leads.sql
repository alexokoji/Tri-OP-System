-- A WhatsApp message from someone who is still a lead (not yet a client) is placed on that lead.
ALTER TABLE whatsapp_inbound DROP CONSTRAINT IF EXISTS whatsapp_inbound_subject_type_check;
ALTER TABLE whatsapp_inbound ADD CONSTRAINT whatsapp_inbound_subject_type_check CHECK (subject_type IN ('client', 'realtor', 'user', 'lead'));
