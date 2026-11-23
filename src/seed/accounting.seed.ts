import { INestApplication, Injectable, Logger } from '@nestjs/common';
import { DbService } from '../db/db.service';
import { AssetsService } from '../modules/accounting/assets.service';
import { BankService } from '../modules/accounting/bank.service';
import { PayablesService } from '../modules/accounting/payables.service';
import { PayrollJournalService } from '../modules/accounting/payroll-journal.service';
import { AccountingSetupService } from '../modules/accounting/setup.service';
import { TaxService } from '../modules/accounting/tax.service';
import { ApprovalsService } from '../platform/approvals/approvals.service';
import { AuthService } from '../platform/auth/auth.service';

const iso = (d: Date) => d.toISOString().slice(0, 10);
const daysAgo = (n: number) => iso(new Date(Date.now() - n * 864e5));
const dmy = (s: string) => `${s.slice(8, 10)}/${s.slice(5, 7)}/${s.slice(0, 4)}`;
const N = 100;                                                      // kobo per naira

/**
 * Synthetic accounting data for demo mode: vendors and bills (some paid, one overdue, some waiting for approval), two bank accounts with an
 * imported statement to reconcile, fixed assets with last month's depreciation, a withholding tax remittance, and a payroll journal awaiting
 * approval. Idempotent (marked in the company settings). Runs from `seedAccountingDemo(app)` or, in demo mode, the first time a person opens
 * one of the accounting screens.
 */
@Injectable()
export class AccountingSeedService {
  private log = new Logger('AccountingSeed');
  private running = new Map<string, Promise<void>>();
  constructor(
    private db: DbService, private auth: AuthService, private setup: AccountingSetupService, private payables: PayablesService, private bank: BankService,
    private assets: AssetsService, private tax: TaxService, private payroll: PayrollJournalService, private approvals: ApprovalsService,
  ) {}

  ensure(companyId: string): Promise<void> {
    let p = this.running.get(companyId);
    if (!p) { p = this.seed(companyId).catch((e) => this.log.error(e?.stack || String(e))); this.running.set(companyId, p); }
    return p;
  }

  private async seed(companyId: string) {
    const co = (await this.db.system(`SELECT settings FROM companies WHERE id = $1`, [companyId])).rows[0];
    if (!co || co.settings?.acc_demo_seeded) return;
    const users = (await this.db.system(`SELECT id, email FROM users WHERE company_id = $1 AND email IN ('finance1@triconna.demo','finance2@triconna.demo','coo@triconna.demo')`, [companyId])).rows;
    const id = (e: string) => users.find((u: any) => u.email === e)?.id as string | undefined;
    if (!id('finance1@triconna.demo') || !id('finance2@triconna.demo')) return;         // not the demo company
    const f1 = await this.auth.loadUser(id('finance1@triconna.demo')!, companyId), f2 = await this.auth.loadUser(id('finance2@triconna.demo')!, companyId);
    const run = <T,>(u: { id: string }, fn: () => Promise<T>) => this.db.runInTenant(companyId, u.id, fn);

    await run(f1, () => this.setup.ensure());
    // Bank accounts, and a statement imported from CSV that mirrors what the collections account did, plus a few lines the books do not have yet
    const accts = await run(f1, async () => ({
      collections: await this.bank.createAccount({ name: 'Collections account', bank_name: 'Demo Bank', account_no: '0123456789', account_name: 'Triconna Real Estate', ledger_account_code: '1010' }, f1),
      operations: await this.bank.createAccount({ name: 'Operations account', bank_name: 'Demo Bank', account_no: '0987654321', account_name: 'Triconna Real Estate', ledger_account_code: '1011', opening_balance_kobo: 0 }, f1),
    }));
    await run(f1, async () => {
      const js = await this.db.rows(
        `SELECT j.entry_date, j.journal_no, j.memo, sum(l.debit_kobo - l.credit_kobo)::bigint AS net FROM journals j JOIN journal_lines l ON l.journal_id = j.id JOIN accounts a ON a.id = l.account_id
          WHERE a.code = '1010' GROUP BY j.id HAVING sum(l.debit_kobo - l.credit_kobo) <> 0 ORDER BY j.entry_date, j.journal_no`);
      const rows = ['Date,Narration,Reference,Debit,Credit,Balance'];
      let bal = 0;
      for (const j of js) {
        bal += j.net;
        const amt = (Math.abs(j.net) / N).toFixed(2);
        rows.push(`${dmy(j.entry_date)},"${String(j.memo).replace(/"/g, '')}",${j.journal_no.replace('JNL', 'TRF')},${j.net < 0 ? amt : ''},${j.net > 0 ? amt : ''},${(bal / N).toFixed(2)}`);
      }
      rows.push(`${dmy(daysAgo(1))},"Account maintenance charge",CHG-0001,5750.00,,${((bal -= 575000) / N).toFixed(2)}`);
      rows.push(`${dmy(daysAgo(1))},"Interest on balance",INT-0001,,1200.00,${((bal += 120000) / N).toFixed(2)}`);
      rows.push(`${dmy(daysAgo(0))},"Transfer from unknown sender",NIP-77123,,45000.00,${((bal += 4500000) / N).toFixed(2)}`);
      await this.bank.importStatement(accts.collections!.id, { buffer: Buffer.from(rows.join('\n')), name: 'collections-statement.csv' }, {}, f1);
    });

    // Vendors: four approved, one waiting for a second officer
    const vend: Record<string, string> = {};
    await run(f1, async () => {
      const mk = async (key: string, name: string, extra: any, approved: boolean) => {
        const v: any = await this.payables.createVendor({ name, payment_terms_days: 14, wht_applies: false, ...extra }, f1);
        vend[key] = v.id;
        if (approved) await this.db.query(`UPDATE vendors SET status = 'approved', approved_at = now() WHERE id = $1`, [v.id]).then(() => this.db.query(`UPDATE approval_requests SET status = 'approved', decided_at = now() WHERE id = $1`, [v.approval_request_id]));
      };
      await mk('stationery', 'Prime Office Supplies Ltd', { category: 'Office supplies', contact_name: 'Kemi Adewale', email: 'sales@primeoffice.example.invalid', phone: '08031230001', tin: '1234567-0001', bank_name: 'Demo Bank', bank_account_no: '0112233445', bank_account_name: 'Prime Office Supplies Ltd', performance_notes: 'Reliable; delivers within 2 days.' }, true);
      await mk('power', 'Sunrise Power Services', { category: 'Maintenance', contact_name: 'Tunde Bakare', email: 'accounts@sunrisepower.example.invalid', phone: '08031230002', tin: '1234567-0002', payment_terms_days: 30, bank_name: 'Demo Bank', bank_account_no: '0223344556', bank_account_name: 'Sunrise Power Services', performance_notes: 'Generator servicing every quarter.' }, true);
      await mk('isp', 'NetBridge Communications', { category: 'Telecoms', contact_name: 'Amaka Obi', email: 'billing@netbridge.example.invalid', phone: '08031230003', tin: '1234567-0003', bank_name: 'Demo Bank', bank_account_no: '0334455667', bank_account_name: 'NetBridge Communications' }, true);
      await mk('consult', 'Aderemi & Partners (Survey consultants)', { category: 'Professional services', contact_name: 'Bayo Aderemi', email: 'info@aderemipartners.example.invalid', phone: '08031230004', tin: '1234567-0004', wht_applies: true, bank_name: 'Demo Bank', bank_account_no: '0445566778', bank_account_name: 'Aderemi and Partners' }, true);
      await mk('security', 'Guardline Security Services', { category: 'Security', contact_name: 'Ibrahim Musa', email: 'ops@guardline.example.invalid', phone: '08031230005', tin: '1234567-0005', bank_name: 'Demo Bank', bank_account_no: '0556677889', bank_account_name: 'Guardline Security' }, false);
    });
    // Bills: entered by one officer, approved by the other (maker-checker), a few paid
    const bills: Record<string, any> = {};
    await run(f1, async () => {
      const mkBill = async (key: string, vendor: string, description: string, daysBack: number, due: number, lines: any[], vat = true) => {
        bills[key] = await this.payables.createBill({ vendor_id: vend[vendor], description, bill_date: daysAgo(daysBack), due_date: daysAgo(daysBack - due), vat_applies: vat, lines } as any, f1);
      };
      await mkBill('supplies', 'stationery', 'Printer paper, toner and stationery', 6, 14, [{ description: 'A4 paper (carton)', quantity: 10, unit_cost_kobo: 1_850_000, expense_account_code: '6200' }, { description: 'Toner cartridge', quantity: 3, unit_cost_kobo: 4_200_000, expense_account_code: '6200' }]);
      await mkBill('generator', 'power', 'Generator servicing: head office and Epe site', 4, 30, [{ description: 'Quarterly service (2 units)', quantity: 2, unit_cost_kobo: 9_500_000, expense_account_code: '6200' }, { description: 'Diesel filter replacement', quantity: 2, unit_cost_kobo: 1_200_000, expense_account_code: '6200' }]);
      await mkBill('internet', 'isp', 'Fibre internet, September', 40, 14, [{ description: 'Dedicated fibre 100Mbps', quantity: 1, unit_cost_kobo: 15_000_000, expense_account_code: '6200' }]);
      await mkBill('survey', 'consult', 'Boundary survey, Sky View phase 2', 8, 21, [{ description: 'Boundary survey', quantity: 1, unit_cost_kobo: 40_000_000, expense_account_code: '6200' }, { description: 'Beaconing (per plot)', quantity: 12, unit_cost_kobo: 1_500_000, expense_account_code: '6200' }]);
      await mkBill('billboard', 'stationery', 'Billboard vinyl printing: Sky View campaign', 2, 14, [{ description: 'Large format print, 48-sheet', quantity: 6, unit_cost_kobo: 33_000_000, expense_account_code: '6100' }]);
    });
    await run(f2, async () => {
      for (const k of ['supplies', 'generator', 'internet', 'survey']) await this.approvals.decide(bills[k].approval_request_id, 'approve', undefined, f2);
    });
    await run(f1, async () => {
      await this.payables.payNow(bills.supplies.id, { bank_account_id: accts.collections!.id, reference: 'PAY-SEED-1', paid_on: daysAgo(0) }, f1);
      await this.payables.schedulePayment(bills.generator.id, { scheduled_for: iso(new Date(Date.now() + 3 * 864e5)), bank_account_id: accts.operations!.id }, f1);
      // Another bill, this one by the second officer, for the first to approve
    });
    await run(f2, async () => { await this.payables.createBill({ vendor_id: vend.stationery, vendor_invoice_no: 'PO-7781', description: 'Branded folders and calendars', bill_date: daysAgo(1), vat_applies: true, lines: [{ description: 'Branded folders', quantity: 200, unit_cost_kobo: 120_000, expense_account_code: '6100' }] } as any, f2); });

    // Fixed assets, last month's depreciation, assignments
    const emps = (await this.db.system(`SELECT e.id, u.email FROM employees e JOIN users u ON u.id = e.user_id WHERE e.company_id = $1 AND u.email IN ('sales1@triconna.demo','staff@triconna.demo','finance1@triconna.demo')`, [companyId])).rows;
    const emp = (e: string) => emps.find((x: any) => x.email === e)?.id as string | undefined;
    await run(f1, async () => {
      const mk = (a: any) => this.assets.create({ residual_kobo: 0, funding: 'opening', ...a }, f1);
      await mk({ name: 'Toyota Hilux (site inspections)', category: 'Vehicle', serial_no: 'JTF-4410-LA', supplier: 'Coscharis Motors', location: 'Head office, Lagos', acquired_on: '2025-03-10', cost_kobo: 4_800_000_00, residual_kobo: 800_000_00, life_months: 60, opening_accumulated_kobo: 700_000_00 });
      await mk({ name: 'Perkins 60kVA generator', category: 'Equipment', serial_no: 'PK-60-2231', supplier: 'Sunrise Power Services', location: 'Head office, Lagos', acquired_on: '2025-06-02', cost_kobo: 1_950_000_00, life_months: 60, opening_accumulated_kobo: 130_000_00 });
      await mk({ name: 'Office furniture (open-plan, 40 seats)', category: 'Furniture', location: 'Head office, Lagos', acquired_on: '2025-01-20', cost_kobo: 1_200_000_00, life_months: 96 });
      await mk({ name: 'Dell Latitude laptop (sales)', category: 'IT equipment', serial_no: 'DL-5540-9981', supplier: 'Prime Office Supplies Ltd', location: 'Head office, Lagos', acquired_on: daysAgo(70), cost_kobo: 1_100_000_00, residual_kobo: 100_000_00, life_months: 36, assigned_to: emp('sales1@triconna.demo') });
      await mk({ name: 'Dell Latitude laptop (finance)', category: 'IT equipment', serial_no: 'DL-5540-9982', supplier: 'Prime Office Supplies Ltd', location: 'Head office, Lagos', acquired_on: daysAgo(70), cost_kobo: 1_100_000_00, residual_kobo: 100_000_00, life_months: 36, assigned_to: emp('finance1@triconna.demo') });
      await this.assets.create({ name: 'Survey drone (DJI Matrice)', category: 'Equipment', serial_no: 'DJI-M30-0042', supplier: 'Aderemi & Partners', location: 'Lekki site office', acquired_on: daysAgo(25), cost_kobo: 2_600_000_00, residual_kobo: 200_000_00, life_months: 48, funding: 'bank', bank_account_id: accts.operations!.id, assigned_to: emp('staff@triconna.demo') }, f1);
      const prev = new Date(); prev.setUTCDate(1); prev.setUTCDate(0);
      const month = iso(prev).slice(0, 7);
      if ((await this.assets.preview(month)).count) await this.assets.run(month, f1);
    });

    // WHT deducted this month goes on the remittance list; a payroll journal for last month waits for approval
    await run(f1, async () => {
      try { await this.tax.compute('WHT', iso(new Date()).slice(0, 7), f1); } catch { /* nothing deducted */ }
      const prev = new Date(); prev.setUTCDate(1); prev.setUTCDate(0);
      const month = iso(prev).slice(0, 7);
      const s = await this.payroll.exportSummary(month, f1);
      const gross = s.suggested_gross_kobo > 0 ? s.suggested_gross_kobo : 1_850_000_00;
      await this.payroll.create({ month, gross_kobo: gross, paye_kobo: Math.round(gross * 0.09), pension_kobo: Math.round(gross * 0.08), other_deductions_kobo: s.suggested_other_deductions_kobo, bank_account_id: accts.operations!.id, note: 'Totals returned by the payroll provider' }, f1);
    });

    await this.db.system(`UPDATE companies SET settings = settings || '{"acc_demo_seeded": true}'::jsonb WHERE id = $1`, [companyId]);
    this.log.log('Accounting demo data created');
  }
}

/** Call once after the demo seed has run; also happens by itself the first time an accounting screen is opened in demo mode. */
export async function seedAccountingDemo(app: INestApplication) {
  const db = app.get(DbService), svc = app.get(AccountingSeedService);
  for (const c of (await db.system(`SELECT id FROM companies`)).rows) await svc.ensure(c.id);
}
