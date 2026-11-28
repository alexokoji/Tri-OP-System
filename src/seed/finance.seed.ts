import PDFDocument from 'pdfkit';
import { DbService } from '../db/db.service';
import { BudgetsService } from '../modules/finance/budgets.service';
import { CollectionsService } from '../modules/finance/collections.service';
import { FinanceService } from '../modules/finance/finance.service';
import { InvoicesService } from '../modules/finance/invoices.service';
import { LedgerService } from '../modules/finance/ledger.service';
import { ApprovalsService } from '../platform/approvals/approvals.service';
import { AuthUser } from '../platform/auth/auth.types';
import { FilesService } from '../platform/files/files.service';

const day = (offset: number) => new Date(Date.now() + offset * 864e5).toISOString().slice(0, 10);

function quotePdf(title: string): Promise<Buffer> {
  const doc = new PDFDocument({ size: 'A5', margin: 40 });
  const chunks: Buffer[] = [];
  return new Promise((resolve) => {
    doc.on('data', (c: Buffer) => chunks.push(c)); doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.fontSize(16).text('QUOTATION (demo)', 40, 40).fontSize(11).text(title, 40, 80).text('Synthetic demo file. Not a real quote.', 40, 110);
    doc.end();
  });
}

/**
 * Demo content for the finance screens: invoices in every state, budgets with one line over, follow-up history on overdue
 * installments, a budget change waiting for approval and a quote on a requisition. Idempotent (marked in company settings).
 * Runs inside a company transaction; `get` resolves a provider (app.get or moduleRef.get).
 */
export async function seedFinanceDemo(get: <T>(t: new (...a: any[]) => T) => T): Promise<{ seeded: boolean }> {
  const db = get(DbService);
  const co = await db.one(`SELECT settings FROM companies WHERE id = $1`, [db.companyId]);
  if (co?.settings?.demo_finance_seeded) return { seeded: false };
  await db.query(`UPDATE companies SET settings = settings || '{"demo_finance_seeded": true}'::jsonb WHERE id = $1`, [db.companyId]);
  const users = new Map((await db.rows(`SELECT id, email, department_id FROM users`)).map((u: any) => [u.email, u]));
  const f1 = users.get('finance1@triconna.demo'), f2 = users.get('finance2@triconna.demo');
  if (!f1 || !f2) return { seeded: false };
  const who = (email: string, roles: string[], perms: AuthUser['perms'] = {}): AuthUser => {
    const u = users.get(email);
    return { id: u.id, companyId: db.companyId, homeCompanyId: db.companyId, email, fullName: email, departmentId: u.department_id, roles, perms, teamIds: [u.id], groupWide: false };
  };
  const fin1 = who('finance1@triconna.demo', ['finance_officer']), fin2 = who('finance2@triconna.demo', ['finance_officer']);
  const invoices = get(InvoicesService), approvals = get(ApprovalsService), budgets = get(BudgetsService), collections = get(CollectionsService), ledger = get(LedgerService);
  const lines = (items: [string, number, number][]) => items.map(([description, quantity, unit_price_kobo]) => ({ description, quantity, unit_price_kobo }));

  // Invoices: overdue and part paid, issued and current, paid, draft, void
  const a = await invoices.create({ customer_name: 'Greenfield Court Residents Association', customer_ref: 'FM-0042', income_type: 'facility_management', add_vat: true, terms_days: 14,
    lines: lines([['Security services (monthly)', 1, 450_000_00], ['Cleaning and waste removal (monthly)', 2, 120_000_00]]) }, fin1);
  await invoices.issue(a.id, fin1, day(-40));
  await raw(db, `UPDATE invoices SET due_date = $2 WHERE id = $1`, [a.id, day(-26)]);
  const ap = await invoices.recordPayment(a.id, { amount_kobo: 300_000_00, method: 'bank_transfer', reference: 'TRF 5521', paid_on: day(-20) }, fin1);
  await approvals.decide(ap.approval_request_id, 'approve', undefined, fin2);
  await invoices.recordPayment(a.id, { amount_kobo: 100_000_00, method: 'cash', paid_on: day(-1), note: 'Cash collected by site officer' }, fin1);       // waiting for a second officer
  const b = await invoices.create({ customer_name: 'Okafor & Sons Ltd', income_type: 'consultancy', add_vat: true, terms_days: 14, lines: lines([['Land title advisory (3 plots)', 3, 250_000_00]]) }, fin2);
  await invoices.issue(b.id, fin2, day(-10));
  const c1 = await invoices.create({ customer_name: 'Lekki Retail Unit 7 (tenant: Bola Stores)', income_type: 'rent', add_vat: false, terms_days: 7, lines: lines([['Rent, October', 1, 650_000_00]]) }, fin1);
  await invoices.issue(c1.id, fin1, day(-12));
  const cp = await invoices.recordPayment(c1.id, { amount_kobo: 650_000_00, method: 'bank_transfer', reference: 'TRF 7710', paid_on: day(-8) }, fin1);
  await approvals.decide(cp.approval_request_id, 'approve', undefined, fin2);
  await invoices.create({ customer_name: 'Velcrest Estate Management Committee', income_type: 'facility_management', add_vat: true, terms_days: 30, lines: lines([['Estate management set-up', 1, 900_000_00]]) }, fin1);
  const d = await invoices.create({ customer_name: 'Wrong Customer Ltd', income_type: 'other', add_vat: false, lines: lines([['Documentation fee', 1, 80_000_00]]) }, fin1);
  await invoices.issue(d.id, fin1, day(-5));
  await invoices.void(d.id, 'Raised against the wrong customer', fin1);

  // Budgets: this financial year, one line over, one request waiting
  const dept = async (name: string) => (await db.one(`SELECT id FROM departments WHERE name = $1`, [name]))?.id as string | undefined;
  const sales = await dept('Sales'), finance = await dept('Finance'), ops = await dept('Operations'), mkt = await dept('Marketing');
  const exec = users.get('coo@triconna.demo');
  const set = async (departmentId: string | undefined, category: string, amountKobo: number) => { if (departmentId) await budgets.applyDirect({ department_id: departmentId, category, amount_kobo: amountKobo, reason: 'Annual budget' }, { id: exec.id }); };
  await set(sales, 'Marketing', 3_000_000_00); await set(sales, 'Travel & logistics', 400_000_00); await set(finance, 'Office & admin', 600_000_00);
  await set(ops, 'Site works', 25_000_000_00); await set(mkt, 'Marketing', 8_000_000_00);
  const spend = async (departmentId: string | undefined, category: string, title: string, amountKobo: number, account: string, by: string) => {
    if (!departmentId) return;
    const r = await db.one(
      `INSERT INTO expense_requisitions (company_id, req_no, department_id, requested_by, title, amount_kobo, expense_account_code, category, status, paid_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'paid',now()) RETURNING id, req_no`, [db.companyId, `REQ-DEMO-${Math.random().toString(36).slice(2, 7).toUpperCase()}`, departmentId, users.get(by).id, title, amountKobo, account, category]);
    await ledger.postEvent('expense.paid', { amountKobo, sourceType: 'requisition', sourceId: r!.id, memo: `${r!.req_no}: ${title}`, debitAccount: account });
  };
  await spend(sales, 'Marketing', 'Instagram and radio campaign, October', 1_150_000_00, '6100', 'hod.sales@triconna.demo');
  await spend(sales, 'Travel & logistics', 'Inspection bus hire, September and October', 560_000_00, '6200', 'sales.manager@triconna.demo');
  await spend(finance, 'Office & admin', 'Printer and stationery', 210_000_00, '6200', 'finance1@triconna.demo');
  await spend(ops, 'Site works', 'Velcrest grading, first certificate', 9_400_000_00, '6200', 'pm@triconna.demo');
  if (sales) await budgets.requestChange({ department_id: sales, category: 'Marketing', requested_kobo: 4_000_000_00, reason: 'Year-end campaign and two new billboard sites' }, who('hod.sales@triconna.demo', ['head_of_department'], { budgets: { request: 'department' } }));

  // Collections: follow-ups on the installments that are already overdue
  const overdue = await db.rows(
    `SELECT i.id, s.officer_id FROM sale_installments i JOIN sales s ON s.id = i.sale_id WHERE i.paid_kobo < i.amount_kobo AND i.due_date < $1 AND s.status = 'active' ORDER BY i.due_date, i.seq LIMIT 4`, [day(0)]);
  const log = (officer: string | null, perms: AuthUser['perms']) => { const em = [...users.values()].find((u: any) => u.id === officer)?.email ?? 'finance1@triconna.demo'; return who(em, ['sales_executive'], perms); };
  const full = { collections: { view: 'company', log: 'company', remind: 'company' } } as AuthUser['perms'];
  if (overdue[0]) {
    await collections.logFollowup({ installment_id: overdue[0].id, outcome: 'No answer', note: 'Called twice, phone switched off' }, log(overdue[0].officer_id, full));
    await collections.remind(overdue[0].id, log(overdue[0].officer_id, full));
  }
  if (overdue[1]) await collections.logFollowup({ installment_id: overdue[1].id, outcome: 'Promise to pay', promised_date: day(6), note: 'Client says salary is due on the 28th' }, log(overdue[1].officer_id, full));
  if (overdue[2]) await collections.logFollowup({ installment_id: overdue[2].id, outcome: 'Requested restructure', note: 'Wants to move to a 12-month plan' }, log(overdue[2].officer_id, full));

  // A quote on the billboard requisition
  const bill = await db.one(`SELECT r.id, r.requested_by FROM expense_requisitions r WHERE r.title LIKE 'Billboard refresh%' LIMIT 1`);
  if (bill) {
    const mgr = who('sales.manager@triconna.demo', ['sales_manager'], { files: { upload: 'own' } });
    const up = await get(FilesService).upload({ ...mgr }, { originalname: 'billboard-quote.pdf', buffer: await quotePdf('Billboard refresh, Sky View: 6 faces'), size: 1 }, 'requisition');
    await get(FinanceService).addRequisitionQuote(bill.id, up.ref, { ...mgr, id: bill.requested_by, perms: { requisitions: { pay: 'company' } } } as AuthUser);
  }
  return { seeded: true };
}

async function raw(db: DbService, sql: string, p: any[]) { await db.query(sql, p); }
