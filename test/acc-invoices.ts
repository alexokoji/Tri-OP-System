import { Ctx } from './helpers';

export interface InvoiceRow { no: string; customer: string; type: string; issue: string; due: string; total: number; paid: number; status: string }

/**
 * Puts invoices where the accounting area reads them. Before the finance area is merged there is no invoices table, so a minimal one with the agreed
 * columns is created; once it exists (with its extra columns: subtotal_kobo, vat_kobo, vat_rate, terms_days) the rows are written the way it expects.
 * Returns whether the table records VAT itself, which decides where the output VAT sits in the ledger.
 */
export async function seedInvoices(c: Ctx, rows: InvoiceRow[]): Promise<{ hasVat: boolean }> {
  const co = await c.companyId();
  await c.db.system(`CREATE TABLE IF NOT EXISTS invoices (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL, invoice_no text, customer_name text, customer_ref text, income_type text, issue_date date, due_date date, total_kobo bigint, paid_kobo bigint DEFAULT 0, status text, created_at timestamptz DEFAULT now())`);
  await c.db.system(`SELECT enable_tenant_rls('invoices')`);
  const cols = new Set((await c.db.system(`SELECT column_name FROM information_schema.columns WHERE table_name = 'invoices'`)).rows.map((r: any) => r.column_name));
  const hasVat = cols.has('vat_kobo');
  for (const r of rows) {
    const vat = Math.round((r.total * 750) / 10750);
    const extra = hasVat ? { vat_kobo: vat, subtotal_kobo: r.total - vat, vat_rate: 7.5, terms_days: 14 } : {};
    const data: Record<string, any> = { company_id: co, invoice_no: r.no, customer_name: r.customer, income_type: r.type, issue_date: r.issue, due_date: r.due, total_kobo: r.total, paid_kobo: r.paid, status: r.status, ...extra };
    const keys = Object.keys(data).filter((k) => cols.has(k));
    await c.db.system(`INSERT INTO invoices (${keys.join(',')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(',')})`, keys.map((k) => data[k]));
  }
  return { hasVat };
}
