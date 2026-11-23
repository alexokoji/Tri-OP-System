-- Accounting follow-ups: tax codes on bill and invoice lines, a receipt on a tax filing, packs built in the background, and cancellation charges on a refund.
ALTER TABLE bill_lines ADD COLUMN IF NOT EXISTS tax_code text;
ALTER TABLE invoice_lines ADD COLUMN IF NOT EXISTS tax_code text;
ALTER TABLE tax_remittances ADD COLUMN IF NOT EXISTS receipt_file_id uuid;

ALTER TABLE report_packs ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'ready' CHECK (status IN ('building', 'ready', 'failed'));
ALTER TABLE report_packs ADD COLUMN IF NOT EXISTS error text;
ALTER TABLE report_packs ADD COLUMN IF NOT EXISTS library_doc_id uuid;

ALTER TABLE sale_requests ADD COLUMN IF NOT EXISTS charges_kobo bigint NOT NULL DEFAULT 0 CHECK (charges_kobo >= 0);
ALTER TABLE sale_requests ADD COLUMN IF NOT EXISTS refund_from_code text;
