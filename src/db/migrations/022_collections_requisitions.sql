-- FIN-06 collections follow-up log, FIN-08 requisition quotes and categories

CREATE TABLE collection_followups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id),
  sale_id uuid NOT NULL REFERENCES sales(id),
  installment_id uuid NOT NULL REFERENCES sale_installments(id),
  kind text NOT NULL DEFAULT 'followup' CHECK (kind IN ('followup', 'reminder', 'escalation', 'system')),
  outcome text,
  note text,
  promised_date date,
  level int,                                       -- escalation level reached (escalation entries)
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX collection_followups_inst_idx ON collection_followups (company_id, installment_id, created_at DESC);
SELECT enable_tenant_rls('collection_followups', 'company_id', 'SELECT, INSERT');

ALTER TABLE expense_requisitions ADD COLUMN IF NOT EXISTS category text;
ALTER TABLE expense_requisitions ADD COLUMN IF NOT EXISTS attachments jsonb NOT NULL DEFAULT '[]';   -- [{ file_id, name, content_type, size_bytes, attached_by, attached_at }]
CREATE INDEX IF NOT EXISTS expense_requisitions_dept_idx ON expense_requisitions (company_id, department_id, status);
