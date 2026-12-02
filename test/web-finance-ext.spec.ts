import { fiscalYear } from '../src/common/util';
import { boot, Ctx, freshPlot, simpleRequisitionChain } from './helpers';

const day = (offset: number) => new Date(Date.now() + offset * 864e5).toISOString().slice(0, 10);
const F1 = 'finance1@triconna.demo', F2 = 'finance2@triconna.demo', COO = 'coo@triconna.demo', MD = 'md@triconna.demo', OPS = 'opsdirector@triconna.demo';
const S1 = 'sales1@triconna.demo', S2 = 'sales2@triconna.demo', MGR = 'sales.manager@triconna.demo', HOD = 'hod.sales@triconna.demo', AUD = 'auditor@triconna.demo', STAFF = 'staff@triconna.demo';
const PDF = Buffer.from('%PDF-1.7\n%quote\n');

/** FIN-05 invoices, FIN-09 budgets, FIN-06 collections follow-up, FIN-08 requisition quotes and limits. */
describe('Web interface: invoices, budgets, collections and requisition quotes', () => {
  let c: Ctx;
  beforeAll(async () => { c = await boot(); await simpleRequisitionChain(c); });
  afterAll(async () => { await c.app.close(); });

  const raw = async <T = any>(sql: string, p: any[] = []) => (await c.db.system(sql, p)).rows as T[];
  const del = async (who: string, path: string) => c.http.delete(path).set('authorization', `Bearer ${await c.as(who)}`);
  const upload = async (who: string, data: Buffer, name: string) => c.http.post('/files').set('authorization', `Bearer ${await c.as(who)}`).attach('file', data, name);
  const uid = async (email: string) => (await c.get(email, '/me')).body.id as string;
  const dept = async (name: string) => (await c.get(F1, '/directory')).body.departments.find((d: any) => d.name === name).id as string;
  const journalsOf = async (type: string, id: string) => (await c.get(F1, `/accounting/journals?source_type=${type}&limit=2000`)).body.data.filter((j: any) => j.source_id === id);
  const lines = (items: [string, number, number][]) => items.map(([description, quantity, unit_price_kobo]) => ({ description, quantity, unit_price_kobo }));

  describe('FIN-05 invoices', () => {
    let draft: any, inv: any;

    it('is for finance only: sales and staff cannot see or raise invoices; the auditor and executives read', async () => {
      expect((await c.get(S1, '/invoices')).status).toBe(403);
      expect((await c.get(STAFF, '/invoices/aging')).status).toBe(403);
      expect((await c.post(S1, '/invoices', { customer_name: 'X Ltd', income_type: 'rent', lines: lines([['Rent', 1, 100_00]]) })).status).toBe(403);
      expect((await c.get(AUD, '/invoices')).status).toBe(200);
      expect((await c.get(COO, '/invoices')).status).toBe(200);
      expect((await c.post(COO, '/invoices', { customer_name: 'X Ltd', income_type: 'rent', lines: lines([['Rent', 1, 100_00]]) })).status).toBe(403);
    });

    it('validates a new invoice', async () => {
      expect((await c.post(F1, '/invoices', { customer_name: 'Okafor Ltd', income_type: 'rent', lines: [] })).status).toBe(400);
      expect((await c.post(F1, '/invoices', { customer_name: 'Okafor Ltd', income_type: 'gifts', lines: lines([['Rent', 1, 100_00]]) })).status).toBe(400);
      expect((await c.post(F1, '/invoices', { customer_name: 'O', income_type: 'rent', lines: lines([['Rent', 1, 100_00]]) })).status).toBe(400);
      expect((await c.post(F1, '/invoices', { customer_name: 'Okafor Ltd', income_type: 'rent', lines: lines([['Rent', 1, -5]]) })).status).toBe(400);
      expect((await c.post(F1, '/invoices', { customer_name: 'Okafor Ltd', income_type: 'rent', lines: lines([['Rent', 0, 5000]]) })).status).toBe(400);
    });

    it('creates a draft with several lines and company VAT, without a number yet; a draft can be edited and deleted', async () => {
      const r = await c.post(F1, '/invoices', { customer_name: 'Greenfield Court Association', customer_ref: 'FM-0042', income_type: 'facility_management', add_vat: true, terms_days: 14,
        lines: lines([['Security (monthly)', 1, 400_000_00], ['Cleaning (monthly)', 2, 150_000_00]]) });
      expect(r.status).toBe(201);
      draft = r.body;
      expect(draft).toMatchObject({ status: 'draft', invoice_no: null, subtotal_kobo: 700_000_00, vat_kobo: 52_500_00, total_kobo: 752_500_00, paid_kobo: 0, balance_kobo: 752_500_00 });
      expect(draft.lines).toHaveLength(2);
      expect(draft.due_date).toBe(day(14));
      expect(await journalsOf('invoice', draft.id)).toHaveLength(0);                       // nothing in the ledger until it is issued

      const upd = await c.put(F1, `/invoices/${draft.id}`, { add_vat: false, lines: lines([['Security (monthly)', 1, 400_000_00]]) });
      expect(upd.status).toBe(200);
      expect(upd.body).toMatchObject({ subtotal_kobo: 400_000_00, vat_kobo: 0, total_kobo: 400_000_00 });
      expect(upd.body.lines).toHaveLength(1);

      const tmp = (await c.post(F1, '/invoices', { customer_name: 'Throwaway', income_type: 'other', lines: lines([['Misc', 1, 1000_00]]) })).body;
      expect((await del(COO, `/invoices/${tmp.id}`)).status).toBe(403);
      expect((await del(F1, `/invoices/${tmp.id}`)).status).toBe(200);
      expect((await c.get(F1, `/invoices/${tmp.id}`)).status).toBe(404);
      expect((await raw(`SELECT action FROM audit_log WHERE entity_id = $1`, [tmp.id])).map((a: any) => a.action)).toEqual(expect.arrayContaining(['invoice.created', 'invoice.draft_deleted']));
    });

    it('issues with the next sequential number and posts receivable then income and VAT to the ledger', async () => {
      const upd = await c.put(F1, `/invoices/${draft.id}`, { add_vat: true, lines: lines([['Security (monthly)', 1, 400_000_00], ['Cleaning (monthly)', 2, 150_000_00]]) });
      expect(upd.body.total_kobo).toBe(752_500_00);
      expect((await c.post(S1, `/invoices/${draft.id}/issue`)).status).toBe(403);
      const r = await c.post(F1, `/invoices/${draft.id}/issue`);
      expect(r.status).toBe(201);
      inv = r.body;
      expect(inv.status).toBe('issued');
      expect(inv.invoice_no).toMatch(/^INV-\d{4}-\d{5}$/);
      expect(inv.issue_date).toBe(day(0));
      const js = await journalsOf('invoice', inv.id);
      expect(js).toHaveLength(1);
      const l = js[0].lines;
      expect(l.find((x: any) => x.code === '1100').debit_kobo).toBe(752_500_00);
      expect(l.find((x: any) => x.code === '4030').credit_kobo).toBe(700_000_00);
      expect(l.find((x: any) => x.code === '2100').credit_kobo).toBe(52_500_00);
      expect(inv.journal_no).toBe(js[0].journal_no);

      expect((await c.post(F1, `/invoices/${draft.id}/issue`)).status).toBe(409);                     // already issued
      expect((await c.put(F1, `/invoices/${draft.id}`, { customer_name: 'Someone Else' })).status).toBe(409);
      expect((await del(F1, `/invoices/${draft.id}`)).status).toBe(409);

      const next = (await c.post(F1, '/invoices', { customer_name: 'Second Customer', income_type: 'consultancy', lines: lines([['Advisory', 1, 100_000_00]]) })).body;
      const nr = (await c.post(F1, `/invoices/${next.id}/issue`)).body;
      expect(Number(nr.invoice_no.slice(-5))).toBe(Number(inv.invoice_no.slice(-5)) + 1);              // gapless and sequential
    });

    it('lists with filters', async () => {
      const all = (await c.get(F1, '/invoices')).body.data;
      expect(all.some((i: any) => i.id === inv.id && i.balance_kobo === 752_500_00)).toBe(true);
      expect((await c.get(F1, '/invoices?income_type=consultancy')).body.data.every((i: any) => i.income_type === 'consultancy')).toBe(true);
      expect((await c.get(F1, '/invoices?status=draft')).body.data.every((i: any) => i.status === 'draft')).toBe(true);
      expect((await c.get(F1, '/invoices?q=greenfield')).body.data.map((i: any) => i.id)).toContain(inv.id);
      expect((await c.get(F1, '/invoices?status=open')).body.data.every((i: any) => ['issued', 'part_paid'].includes(i.status))).toBe(true);
    });

    it('a payment is recorded by one officer, confirmed by a second, and only then posts and reduces the balance', async () => {
      const pay = await c.post(F1, `/invoices/${inv.id}/payments`, { amount_kobo: 300_000_00, method: 'bank_transfer', reference: 'TRF 99231', paid_on: day(0) });
      expect(pay.status).toBe(201);
      expect(pay.body.payment.status).toBe('pending');
      let cur = (await c.get(F1, `/invoices/${inv.id}`)).body;
      expect(cur).toMatchObject({ status: 'issued', paid_kobo: 0 });                                  // nothing counts until the second officer confirms
      expect(cur.payments[0]).toMatchObject({ status: 'pending', approval_status: 'pending' });
      expect(await journalsOf('invoice_payment', pay.body.payment.id)).toHaveLength(0);

      const aprId = pay.body.approval_request_id;
      expect((await c.post(F1, `/approvals/${aprId}/approve`, {})).status).toBe(403);                  // maker-checker
      expect((await c.post(S1, `/approvals/${aprId}/approve`, {})).status).toBe(403);
      expect((await c.post(F2, `/approvals/${aprId}/approve`, {})).status).toBe(201);

      cur = (await c.get(F1, `/invoices/${inv.id}`)).body;
      expect(cur).toMatchObject({ status: 'part_paid', paid_kobo: 300_000_00, balance_kobo: 452_500_00 });
      expect(cur.payments[0].status).toBe('confirmed');
      expect(cur.payments[0].receipt_no).toMatch(/^IRC-\d{4}-\d{5}$/);
      const js = await journalsOf('invoice_payment', pay.body.payment.id);
      expect(js).toHaveLength(1);
      expect(js[0].lines.find((x: any) => x.code === '1010').debit_kobo).toBe(300_000_00);
      expect(js[0].lines.find((x: any) => x.code === '1100').credit_kobo).toBe(300_000_00);

      // the receipt
      const rc = await c.http.get(`/invoices/${inv.id}/payments/${pay.body.payment.id}/receipt`).set('authorization', `Bearer ${await c.as(F1)}`).buffer(true).parse((res, cb) => { const ch: Buffer[] = []; res.on('data', (d: Buffer) => ch.push(d)); res.on('end', () => cb(null, Buffer.concat(ch))); });
      expect(rc.status).toBe(200);
      expect(rc.headers['content-type']).toContain('application/pdf');
      expect((rc.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
    });

    it('refuses payments that do not fit, in the future, or on a draft; a cash payment lands in cash on hand', async () => {
      expect((await c.post(F1, `/invoices/${inv.id}/payments`, { amount_kobo: 999_999_00 })).status).toBe(422);
      expect((await c.post(F1, `/invoices/${inv.id}/payments`, { amount_kobo: 0 })).status).toBe(400);
      expect((await c.post(F1, `/invoices/${inv.id}/payments`, { amount_kobo: 1000, paid_on: day(3) })).status).toBe(422);
      expect((await c.post(S1, `/invoices/${inv.id}/payments`, { amount_kobo: 1000 })).status).toBe(403);
      const d2 = (await c.post(F1, '/invoices', { customer_name: 'Draft Only', income_type: 'other', lines: lines([['x', 1, 5000_00]]) })).body;
      expect((await c.post(F1, `/invoices/${d2.id}/payments`, { amount_kobo: 1000 })).status).toBe(409);

      const cash = await c.post(F1, `/invoices/${inv.id}/payments`, { amount_kobo: 100_000_00, method: 'cash' });
      expect(cash.status).toBe(201);
      // a second pending payment cannot exceed what is left once the first is counted
      expect((await c.post(F1, `/invoices/${inv.id}/payments`, { amount_kobo: 400_000_00 })).status).toBe(422);
      expect((await c.post(F2, `/approvals/${cash.body.approval_request_id}/approve`, {})).status).toBe(201);
      const js = await journalsOf('invoice_payment', cash.body.payment.id);
      expect(js[0].lines.find((x: any) => x.code === '1050').debit_kobo).toBe(100_000_00);
    });

    it('a rejected payment leaves the invoice untouched; paying the balance settles it', async () => {
      const bad = await c.post(F1, `/invoices/${inv.id}/payments`, { amount_kobo: 50_000_00, reference: 'no such transfer' });
      expect((await c.post(F2, `/approvals/${bad.body.approval_request_id}/reject`, {})).status).toBe(400);   // a reason is needed
      expect((await c.post(F2, `/approvals/${bad.body.approval_request_id}/reject`, { comment: 'Not on the bank statement' })).status).toBe(201);
      let cur = (await c.get(F1, `/invoices/${inv.id}`)).body;
      expect(cur.paid_kobo).toBe(400_000_00);
      expect(cur.payments.find((p: any) => p.id === bad.body.payment.id)).toMatchObject({ status: 'rejected', reject_reason: 'Not on the bank statement' });
      expect(await journalsOf('invoice_payment', bad.body.payment.id)).toHaveLength(0);

      const rest = await c.post(F1, `/invoices/${inv.id}/payments`, { amount_kobo: 352_500_00, method: 'cheque', reference: 'CHQ 0042' });
      expect((await c.post(F2, `/approvals/${rest.body.approval_request_id}/approve`, {})).status).toBe(201);
      cur = (await c.get(F1, `/invoices/${inv.id}`)).body;
      expect(cur).toMatchObject({ status: 'paid', paid_kobo: 752_500_00, balance_kobo: 0 });
      expect((await c.post(F1, `/invoices/${inv.id}/payments`, { amount_kobo: 100 })).status).toBe(409);
    });

    it('voids an unpaid issued invoice with a reason (reversing the ledger), never one that has been paid', async () => {
      expect((await c.post(F1, `/invoices/${inv.id}/void`, { reason: 'Customer asked' })).status).toBe(409);        // payments received
      const v = (await c.post(F1, '/invoices', { customer_name: 'Void Me Ltd', income_type: 'rent', add_vat: true, lines: lines([['Rent Q4', 1, 1_000_000_00]]) })).body;
      expect((await c.post(F1, `/invoices/${v.id}/void`, { reason: 'Not issued yet' })).status).toBe(409);          // a draft is deleted, not voided
      await c.post(F1, `/invoices/${v.id}/issue`);
      const tbBefore = (await c.get(F1, '/accounting/trial-balance')).body;
      expect((await c.post(F1, `/invoices/${v.id}/void`, { reason: 'x' })).status).toBe(400);                         // reason too short
      expect((await c.post(COO, `/invoices/${v.id}/void`, { reason: 'Wrong customer' })).status).toBe(403);
      const r = await c.post(F1, `/invoices/${v.id}/void`, { reason: 'Wrong customer' });
      expect(r.status).toBe(201);
      expect(r.body).toMatchObject({ status: 'void', void_reason: 'Wrong customer' });
      const tbAfter = (await c.get(F1, '/accounting/trial-balance')).body;
      const bal = (tb: any, code: string) => { const a = tb.accounts.find((x: any) => x.code === code); return a.debit_kobo - a.credit_kobo; };
      expect(bal(tbAfter, '1100') - bal(tbBefore, '1100')).toBe(-1_075_000_00);                                        // receivable reversed
      expect(tbAfter.balanced).toBe(true);
      expect((await c.post(F1, `/invoices/${v.id}/void`, { reason: 'Again please' })).status).toBe(409);
      expect((await c.post(F1, `/invoices/${v.id}/payments`, { amount_kobo: 100 })).status).toBe(409);

      // a pending payment blocks a void until it is dealt with
      const w = (await c.post(F1, '/invoices', { customer_name: 'Pending Pay Ltd', income_type: 'other', lines: lines([['Fee', 1, 20_000_00]]) })).body;
      await c.post(F1, `/invoices/${w.id}/issue`);
      const wp = await c.post(F1, `/invoices/${w.id}/payments`, { amount_kobo: 5_000_00 });
      expect((await c.post(F1, `/invoices/${w.id}/void`, { reason: 'Changed our mind' })).status).toBe(409);
      await c.post(F2, `/approvals/${wp.body.approval_request_id}/reject`, { comment: 'Duplicate' });
      expect((await c.post(F1, `/invoices/${w.id}/void`, { reason: 'Changed our mind' })).status).toBe(201);
    });

    it('ages what is owed by days past due', async () => {
      const o = (await c.post(F1, '/invoices', { customer_name: 'Old Debt Ltd', income_type: 'rent', lines: lines([['Rent', 1, 500_000_00]]) })).body;
      await c.post(F1, `/invoices/${o.id}/issue`);
      await raw(`UPDATE invoices SET due_date = $2, issue_date = $3 WHERE id = $1`, [o.id, day(-45), day(-75)]);
      const a = (await c.get(F1, '/invoices/aging')).body;
      const item = a.items.find((i: any) => i.id === o.id);
      expect(item).toMatchObject({ bucket: '31_60', outstanding_kobo: 500_000_00, days_overdue: 45 });
      expect(a.buckets['31_60'].count).toBeGreaterThan(0);
      expect(a.overdue_total_kobo).toBeGreaterThanOrEqual(500_000_00);
      expect(a.buckets.current.count).toBeGreaterThan(0);
      const list = (await c.get(F1, '/invoices?overdue=true')).body.data;
      expect(list.find((i: any) => i.id === o.id)).toMatchObject({ overdue: true, days_overdue: 45 });
      expect((await c.get(AUD, '/invoices/aging')).status).toBe(200);
    });

    it('prints a PDF invoice', async () => {
      const r = await c.http.get(`/invoices/${inv.id}/pdf`).set('authorization', `Bearer ${await c.as(F1)}`).buffer(true).parse((res, cb) => { const ch: Buffer[] = []; res.on('data', (d: Buffer) => ch.push(d)); res.on('end', () => cb(null, Buffer.concat(ch))); });
      expect(r.status).toBe(200);
      expect(r.headers['content-type']).toContain('application/pdf');
      expect((r.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
      expect((await c.http.get(`/invoices/${inv.id}/pdf`)).status).toBe(401);
      expect((await c.get(S1, `/invoices/${inv.id}/pdf`)).status).toBe(403);
    });

    it('refuses to post into a closed period, and uses no number when it does', async () => {
      const x = (await c.post(F1, '/invoices', { customer_name: 'Closed Period Ltd', income_type: 'other', lines: lines([['Fee', 1, 9_000_00]]) })).body;
      const period = (await c.get(F1, '/accounting/periods')).body.data.find((p: any) => p.start_date <= day(0) && p.end_date >= day(0));
      await raw(`UPDATE accounting_periods SET status = 'closed' WHERE id = $1`, [period.id]);
      const before = (await c.get(F1, '/invoices?status=issued')).body.data.length;
      expect((await c.post(F1, `/invoices/${x.id}/issue`)).status).toBe(409);
      expect((await c.get(F1, `/invoices/${x.id}`)).body).toMatchObject({ status: 'draft', invoice_no: null });
      await raw(`UPDATE accounting_periods SET status = 'open' WHERE id = $1`, [period.id]);
      expect((await c.get(F1, '/invoices?status=issued')).body.data.length).toBe(before);
      expect((await c.post(F1, `/invoices/${x.id}/issue`)).status).toBe(201);
    });

    it('keeps companies apart', async () => {
      const created = await c.post('admin@triconna.demo', '/admin/companies', { code: 'TRI', name: 'Invoice Isolation Co' });
      const sw = await c.post(MD, '/auth/switch-company', { company_id: created.body.id });
      expect(sw.status).toBe(200);
      const other = await c.http.get('/invoices').set('authorization', `Bearer ${sw.body.access_token}`);
      expect(other.status).toBe(200);
      expect(other.body.data).toEqual([]);
      expect((await c.http.get(`/invoices/${inv.id}`).set('authorization', `Bearer ${sw.body.access_token}`)).status).toBe(404);
      const b = await c.http.get('/finance/budgets').set('authorization', `Bearer ${sw.body.access_token}`);
      expect(b.body.data).toEqual([]);
      await expect(c.db.runInTenant(created.body.id, undefined, () => c.db.query(
        `INSERT INTO invoices (company_id, customer_name, income_type, due_date) VALUES ($1,'Hack','other', now())`, [inv.company_id]))).rejects.toThrow();
    });
  });

  describe('FIN-09 budgets', () => {
    const fy = fiscalYear(day(0), 7);
    let sales: string, finance: string;
    beforeAll(async () => { sales = await dept('Sales'); finance = await dept('Finance'); });

    /** An executive sets a line; it takes effect once the accountant approves. */
    const setBudget = async (body: object) => { const r = await c.put(COO, '/finance/budgets', body); expect(r.status).toBe(200); expect(r.body).toMatchObject({ status: 'pending' }); expect((await c.post(F1, `/approvals/${r.body.approval_request_id}/approve`, {})).status).toBe(201); return r; };

    it('lists the current financial year, for those allowed', async () => {
      const r = await c.get(F1, '/finance/budgets');
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({ fy, current_fy: fy, data: [] });
      expect(r.body.fy_label).toBe(`FY${fy - 1}/${String(fy).slice(2)}`);
      expect(r.body.start).toBe(`${fy - 1}-07-01`);
      expect(r.body.end).toBe(`${fy}-06-30`);
      expect((await c.get(S1, '/finance/budgets')).status).toBe(403);
      expect((await c.get(AUD, '/finance/budgets')).status).toBe(200);
      expect((await c.get(HOD, '/finance/budgets')).status).toBe(200);
    });

    it('an executive sets a line, the accountant approves it, and it can be edited until then', async () => {
      const body = { department_id: sales, category: 'Marketing', amount_kobo: 1_000_000_00 };
      expect((await c.put(F1, '/finance/budgets', body)).status).toBe(403);
      expect((await c.put(HOD, '/finance/budgets', body)).status).toBe(403);
      expect((await c.put(COO, '/finance/budgets', { ...body, amount_kobo: -1 })).status).toBe(400);
      expect((await c.put(COO, '/finance/budgets', { ...body, department_id: '00000000-0000-4000-8000-000000000000' })).status).toBe(404);
      expect((await c.put(COO, '/finance/budgets', { ...body, fy: fy + 9 })).status).toBe(400);
      const waiting = await c.put(COO, '/finance/budgets', body);
      expect(waiting.status).toBe(200); expect(waiting.body).toMatchObject({ status: 'pending', requested_kobo: 1_000_000_00 });
      expect((await c.get(F1, '/finance/budgets')).body.data).toHaveLength(0);                                 // nothing changes until the accountant approves
      expect((await c.put(COO, '/finance/budgets', body)).status).toBe(409);                                    // already waiting: edit it instead
      expect((await c.post(COO, `/approvals/${waiting.body.approval_request_id}/approve`, {})).status).toBe(403);   // not the accountant
      const edited = await c.patch(COO, `/finance/budgets/changes/${waiting.body.id}`, { requested_kobo: 900_000_00 });
      expect(edited.status).toBe(200); expect(edited.body).toMatchObject({ status: 'pending', requested_kobo: 900_000_00 });
      expect((await c.patch(F2, `/finance/budgets/changes/${waiting.body.id}`, { requested_kobo: 1_000_000_00 })).status).toBe(200);   // Finance can edit too
      expect((await c.patch(S1, `/finance/budgets/changes/${waiting.body.id}`, { requested_kobo: 1 })).status).toBe(403);
      expect((await c.post(F1, `/approvals/${waiting.body.approval_request_id}/approve`, {})).status).toBeGreaterThanOrEqual(400);   // the first request was closed by the edit
      expect((await c.post(F1, `/approvals/${edited.body.approval_request_id}/approve`, {})).status).toBeGreaterThanOrEqual(400);
      const again = (await c.get(F1, '/finance/budgets/changes')).body.data.find((x: any) => x.id === waiting.body.id);
      expect((await c.post(F1, `/approvals/${again.approval_id}/approve`, {})).status).toBe(201);
      await setBudget({ department_id: finance, category: 'Office & admin', amount_kobo: 500_000_00 });
      const list = (await c.get(F1, '/finance/budgets')).body;
      expect(list.data.find((b: any) => b.department_id === sales && b.category === 'Marketing')).toMatchObject({ amount_kobo: 1_000_000_00, actual_kobo: 0, remaining_kobo: 1_000_000_00, flag: 'ok', department_name: 'Sales' });
      expect(list.totals.budget_kobo).toBe(1_500_000_00);
      const changes = (await c.get(F1, '/finance/budgets/changes')).body.data;
      expect(changes.find((x: any) => x.category === 'Marketing')).toMatchObject({ direct: true, status: 'approved', requested_kobo: 1_000_000_00 });
      expect((await raw(`SELECT action FROM audit_log WHERE action = 'budget.changed'`)).length).toBeGreaterThan(0);
    });

    it('a department head sees and asks about their own department only', async () => {
      const mine = (await c.get(HOD, '/finance/budgets')).body.data;
      expect(mine.length).toBeGreaterThan(0);
      expect(mine.every((b: any) => b.department_id === sales)).toBe(true);
      const req = { category: 'Marketing', requested_kobo: 1_500_000_00, reason: 'Q4 billboard campaign' };
      expect((await c.post(HOD, '/finance/budgets/changes', { ...req, department_id: finance })).status).toBe(403);
      expect((await c.post(HOD, '/finance/budgets/changes', { ...req, department_id: sales, reason: 'no' })).status).toBe(400);
      expect((await c.post(HOD, '/finance/budgets/changes', { ...req, department_id: sales, requested_kobo: 1_000_000_00 })).status).toBe(400);   // same amount
      expect((await c.post(S1, '/finance/budgets/changes', { ...req, department_id: sales })).status).toBe(403);
    });

    it('a change request goes to the accountant, then updates the line', async () => {
      const r = await c.post(HOD, '/finance/budgets/changes', { department_id: sales, category: 'Marketing', requested_kobo: 1_500_000_00, reason: 'Q4 billboard campaign' });
      expect(r.status).toBe(201);
      expect(r.body).toMatchObject({ status: 'pending', current_kobo: 1_000_000_00, requested_kobo: 1_500_000_00 });
      expect((await c.post(HOD, '/finance/budgets/changes', { department_id: sales, category: 'Marketing', requested_kobo: 1_200_000_00, reason: 'Another try' })).status).toBe(409);   // already waiting
      const apr = r.body.approval_request_id;
      expect((await c.post(HOD, `/approvals/${apr}/approve`, {})).status).toBe(403);                         // not their own
      expect((await c.post(COO, `/approvals/${apr}/approve`, {})).status).toBe(403);                         // the accountant approves budgets
      expect((await c.get(F1, '/finance/budgets')).body.data.find((b: any) => b.category === 'Marketing' && b.department_id === sales).amount_kobo).toBe(1_000_000_00);   // not yet
      expect((await c.post(F1, `/approvals/${apr}/approve`, {})).status).toBe(201);
      expect((await c.get(F1, '/finance/budgets')).body.data.find((b: any) => b.category === 'Marketing' && b.department_id === sales).amount_kobo).toBe(1_500_000_00);
      const ch = (await c.get(HOD, '/finance/budgets/changes')).body.data.find((x: any) => x.id === r.body.id);
      expect(ch).toMatchObject({ status: 'approved', approval_id: apr });

      // a rejected request changes nothing
      const r2 = await c.post(F1, '/finance/budgets/changes', { department_id: finance, category: 'Office & admin', requested_kobo: 900_000_00, reason: 'New printers and furniture' });
      expect((await c.post(F2, `/approvals/${r2.body.approval_request_id}/reject`, { comment: 'Defer to next quarter' })).status).toBe(201);
      expect((await c.get(F1, '/finance/budgets')).body.data.find((b: any) => b.category === 'Office & admin').amount_kobo).toBe(500_000_00);
      expect((await c.get(F1, '/finance/budgets/changes')).body.data.find((x: any) => x.id === r2.body.id)).toMatchObject({ status: 'rejected', decision_note: 'Defer to next quarter' });
    });

    it('measures actual spend from paid requisitions in the ledger, by department and category, and flags over-budget', async () => {
      await setBudget({ department_id: sales, category: 'Travel & logistics', amount_kobo: 300_000_00 });
      const mk = async (title: string, amount: number) => (await c.post(MGR, '/requisitions', { title, amount_kobo: amount, category: 'Travel & logistics', items: [{ description: title, quantity: 1, unit_cost_kobo: amount }] }));
      const r1 = await mk('Inspection bus hire', 200_000_00);
      expect(r1.status).toBe(201);
      expect(r1.body.budget_check).toMatchObject({ has_budget: true, budget_kobo: 300_000_00, over_budget: false });
      const r2 = await mk('Site tour vehicles', 150_000_00);
      expect(r2.body.budget_check).toMatchObject({ over_budget: true });                                  // warns, does not block
      expect(r2.body.category).toBe('Travel & logistics');

      // approved but unpaid is committed, not actual
      await c.post(F1, `/approvals/${r1.body.approval_request_id}/approve`, {});
      let line = (await c.get(F1, '/finance/budgets')).body.data.find((b: any) => b.category === 'Travel & logistics');
      expect(line).toMatchObject({ actual_kobo: 0, committed_kobo: 350_000_00, flag: 'ok', will_exceed: true });          // approved plus still pending

      await c.post(F1, `/requisitions/${r1.body.id}/pay`);
      line = (await c.get(F1, '/finance/budgets')).body.data.find((b: any) => b.category === 'Travel & logistics');
      expect(line).toMatchObject({ actual_kobo: 200_000_00, committed_kobo: 150_000_00, remaining_kobo: 100_000_00, used_pct: 67, flag: 'ok' });

      await c.post(F1, `/approvals/${r2.body.approval_request_id}/approve`, {});
      await c.post(F1, `/requisitions/${r2.body.id}/pay`);
      const list = (await c.get(F1, '/finance/budgets')).body;
      line = list.data.find((b: any) => b.category === 'Travel & logistics');
      expect(line).toMatchObject({ actual_kobo: 350_000_00, remaining_kobo: -50_000_00, flag: 'over' });
      expect(list.totals.over_count).toBeGreaterThanOrEqual(1);
      expect(list.ledger.expense_total_kobo).toBeGreaterThanOrEqual(350_000_00);

      // Finance, executives and the department head were told when the line tipped over
      for (const who of [F2, COO, HOD]) {
        const n = (await c.get(who, '/notifications')).body.data;
        expect(n.some((x: any) => x.type === 'budget.over' && x.title.includes('Travel & logistics'))).toBe(true);
      }
      // the head of department sees this line, with the overspend
      expect((await c.get(HOD, '/finance/budgets')).body.data.find((b: any) => b.category === 'Travel & logistics').flag).toBe('over');
      // spend with no budget line is shown separately
      const un = await c.post(MGR, '/requisitions', { title: 'Team lunch', amount_kobo: 40_000_00, category: 'Training', items: [] });
      await c.post(F1, `/approvals/${un.body.approval_request_id}/approve`, {});
      await c.post(F1, `/requisitions/${un.body.id}/pay`);
      expect((await c.get(F1, '/finance/budgets')).body.unbudgeted.some((x: any) => x.category === 'Training' && x.actual_kobo === 40_000_00)).toBe(true);
    });

    it('keeps each financial year apart', async () => {
      await setBudget({ fy: fy + 1, department_id: sales, category: 'Marketing', amount_kobo: 2_000_000_00 });
      const next = (await c.get(F1, `/finance/budgets?fy=${fy + 1}`)).body;
      expect(next.data).toHaveLength(1);
      expect(next.start).toBe(`${fy}-07-01`);
      expect((await c.get(F1, '/finance/budgets')).body.data.every((b: any) => b.fy === fy)).toBe(true);
    });
  });

  describe('FIN-08 requisition quotes and limits', () => {
    it('shows the approval limits from the configured chains', async () => {
      const r = await c.get(MGR, '/requisitions/limits');
      expect(r.status).toBe(200);
      expect(r.body.bands.length).toBeGreaterThanOrEqual(2);
      expect(r.body.bands[0]).toMatchObject({ min_kobo: 0, max_kobo: 1_000_000_00 });
      expect(r.body.bands[0].steps[0]).toMatchObject({ role: 'finance_officer', role_name: 'Finance Officer' });
      expect(r.body.bands[1].steps.map((s: any) => s.role)).toEqual(['finance_officer', 'company_executive']);
      const big = await c.get(MGR, '/requisitions/limits?amount_kobo=250000000');
      expect(big.body.for_amount.steps).toHaveLength(2);
      const small = await c.get(MGR, '/requisitions/limits?amount_kobo=5000000');
      expect(small.body.for_amount.steps).toHaveLength(1);
      expect((await c.http.get('/requisitions/limits')).status).toBe(401);
    });

    it('attaches a quote when raising, and lets the requester add one later', async () => {
      const up = await upload(MGR, PDF, 'billboard-quote.pdf');
      expect(up.status).toBe(201);
      const r = await c.post(MGR, '/requisitions', { title: 'Billboard: Sky View', amount_kobo: 800_000_00, category: 'Marketing', quote_file: up.body.ref, items: [] });
      expect(r.status).toBe(201);
      expect(r.body.attachments).toHaveLength(1);
      expect(r.body.attachments[0]).toMatchObject({ name: 'billboard-quote.pdf', content_type: 'application/pdf' });
      expect(r.body.attachments[0].download_url).toBe(`/files/${up.body.id}/download`);
      // somebody else's upload, or one already used, is refused before a number is spent
      const nBefore = (await raw(`SELECT count(*)::int AS n FROM expense_requisitions`))[0].n;
      expect((await c.post(MGR, '/requisitions', { title: 'Reuse quote', amount_kobo: 1000_00, quote_file: up.body.ref, items: [] })).status).toBe(404);
      const theirs = await upload(S1, PDF, 'other.pdf');
      expect((await c.post(MGR, '/requisitions', { title: 'Steal quote', amount_kobo: 1000_00, quote_file: theirs.body.ref, items: [] })).status).toBe(404);
      expect((await raw(`SELECT count(*)::int AS n FROM expense_requisitions`))[0].n).toBe(nBefore);
      expect((await c.post(MGR, '/requisitions', { title: 'Bad ref', amount_kobo: 1000_00, quote_file: 'nonsense', items: [] })).status).toBe(400);

      // who can open the file: the requester, Finance and the approvers; not an unrelated colleague
      const dl = async (who: string) => (await c.http.get(`/files/${up.body.id}/download`).set('authorization', `Bearer ${await c.as(who)}`)).status;
      expect(await dl(MGR)).toBe(200);
      expect(await dl(F1)).toBe(200);
      expect(await dl(COO)).toBe(200);
      expect(await dl(S2)).toBe(404);

      const more = await upload(MGR, PDF, 'second-quote.pdf');
      expect((await c.post(S2, `/requisitions/${r.body.id}/attachments`, { file: more.body.ref })).status).toBe(403);
      const added = await c.post(MGR, `/requisitions/${r.body.id}/attachments`, { file: more.body.ref });
      expect(added.status).toBe(201);
      expect(added.body.attachments.map((a: any) => a.name)).toEqual(['billboard-quote.pdf', 'second-quote.pdf']);
      const detail = await c.get(MGR, `/requisitions/${r.body.id}`);
      expect(detail.body.attachments).toHaveLength(2);
      expect(detail.body.budget_check).toBeTruthy();
      expect((await c.get(S2, `/requisitions/${r.body.id}`)).status).toBe(404);                      // outside S2's scope
      const list = (await c.get(MGR, '/requisitions')).body.data.find((x: any) => x.id === r.body.id);
      expect(list.attachments).toHaveLength(2);
      expect((await raw(`SELECT action FROM audit_log WHERE entity_id = $1`, [r.body.id])).filter((a: any) => a.action === 'requisition.quote_attached')).toHaveLength(2);

      // once decided, a quote can no longer be added
      await c.post(F1, `/approvals/${r.body.approval_request_id}/approve`, {});
      await c.post(COO, `/approvals/${r.body.approval_request_id}/approve`, {});
      const late = await upload(MGR, PDF, 'late.pdf');
      expect((await c.post(MGR, `/requisitions/${r.body.id}/attachments`, { file: late.body.ref })).status).toBe(409);
    });
  });

  describe('FIN-06 collections', () => {
    const newSale = async (name: string, phone: string, plotIdx: number, plan: (price: number) => { due_date: string; amount_kobo: number }[]) => {
      const lead = (await c.post(S1, '/leads', { name, phone, email: `${name.split(' ')[0].toLowerCase()}@example.invalid` })).body;
      const plot = await freshPlot(c, plotIdx);
      const conv = (await c.post(S1, `/leads/${lead.id}/convert`, { plot_id: plot.id, plan_ref: 'TP-PLAN-3M' })).body;
      await c.webhook('plan.published', { sale_ref: conv.sale.sale_no, installments: plan(conv.sale.price_kobo) });
      const inst = (await raw(`SELECT id FROM sale_installments WHERE sale_id = $1 ORDER BY seq LIMIT 1`, [conv.sale.id]))[0].id as string;
      const owner = (await raw(`SELECT u.email FROM sales s JOIN users u ON u.id = s.officer_id WHERE s.id = $1`, [conv.sale.id]))[0].email as string;     // leads are shared out between the executives
      return { sale: conv.sale, installment: inst, client_id: conv.sale.client_id as string, ref: conv.sale.sale_no as string, owner, other: owner === S1 ? S2 : S1 };
    };
    const overdueAt = (days: number) => (price: number) => [{ due_date: day(-days), amount_kobo: Math.floor(price / 2) }, { due_date: day(60), amount_kobo: price - Math.floor(price / 2) }];
    const item = async (who: string, id: string) => (await c.get(who, '/finance/collections')).body.data.find((i: any) => i.installment_id === id);
    let a: any;

    it('lists overdue installments by role scope, with the follow-up metric', async () => {
      a = await newSale('Collect Alpha', '08071110001', 20, overdueAt(10));
      const all = await c.get(F1, '/finance/collections');
      expect(all.status).toBe(200);
      expect(all.body.metrics).toMatchObject({ window_hours: 48, target_pct: 95 });
      const it1 = all.body.data.find((i: any) => i.installment_id === a.installment);
      expect(it1).toMatchObject({ days_overdue: 10, sale_no: a.ref, client_name: 'Collect Alpha', bucket: '0_30', followed_up: false, last_followup: null, followups: 0 });
      expect(it1.label).toMatch(/Instalment 1 of 2|Initial deposit/);
      expect(all.body.buckets['0_30'].count).toBeGreaterThan(0);
      // a sales executive sees only their own sales; another executive sees none of these
      const mine = (await c.get(a.owner, '/finance/collections')).body.data;
      expect(mine.length).toBeGreaterThan(0);
      const s1 = await uid(a.owner);
      expect(mine.every((i: any) => i.officer_id === s1)).toBe(true);
      expect((await c.get(a.other, '/finance/collections')).body.data.some((i: any) => i.installment_id === a.installment)).toBe(false);
      expect((await c.get(COO, '/finance/collections')).status).toBe(200);
      expect((await c.get(STAFF, '/finance/collections')).status).toBe(403);
    });

    it('logs a follow-up with outcome, note and promised date, and counts it in the 48-hour metric', async () => {
      const before = (await c.get(F1, '/finance/collections')).body.metrics;
      const body = { installment_id: a.installment, outcome: 'No answer', note: 'Phone off, will try again tomorrow' };
      expect((await c.post(STAFF, '/finance/collections/followups', body)).status).toBe(403);
      expect((await c.post(a.other, '/finance/collections/followups', body)).status).toBe(403);               // someone else's sale
      expect((await c.post(AUD, '/finance/collections/followups', body)).status).toBe(403);
      expect((await c.post(F1, '/finance/collections/followups', { ...body, outcome: 'Went to lunch' })).status).toBe(400);
      expect((await c.post(F1, '/finance/collections/followups', { ...body, note: '' })).status).toBe(400);
      expect((await c.post(F1, '/finance/collections/followups', { ...body, outcome: 'Promise to pay' })).status).toBe(422);                       // needs a date
      expect((await c.post(F1, '/finance/collections/followups', { ...body, outcome: 'Promise to pay', promised_date: day(-1) })).status).toBe(422);
      expect((await c.post(F1, '/finance/collections/followups', { ...body, installment_id: '00000000-0000-4000-8000-000000000000' })).status).toBe(404);
      const ok = await c.post(F1, '/finance/collections/followups', body);
      expect(ok.status).toBe(201);
      const row = await item(F1, a.installment);
      expect(row).toMatchObject({ followed_up: true, followups: 1 });
      expect(row.last_followup).toMatchObject({ kind: 'followup', outcome: 'No answer', note: 'Phone off, will try again tomorrow' });
      const after = (await c.get(F1, '/finance/collections')).body.metrics;
      expect(after.followed_up_count).toBe(before.followed_up_count + 1);
      // the officer who owns the sale can log too, and is told when somebody else did
      expect((await c.post(a.owner, '/finance/collections/followups', { ...body, note: 'Called again, no answer' })).status).toBe(201);
      expect((await c.get(a.owner, '/notifications')).body.data.some((n: any) => n.type === 'collections.followup' && n.title.includes('Collect Alpha'))).toBe(true);
      const h = (await c.get(F1, `/finance/collections/installments/${a.installment}/history`)).body.data;
      expect(h.map((x: any) => x.note)).toEqual(expect.arrayContaining(['Phone off, will try again tomorrow', 'Called again, no answer']));
      expect((await c.get(a.other, `/finance/collections/installments/${a.installment}/history`)).status).toBe(403);
      expect((await raw(`SELECT 1 FROM audit_log WHERE action = 'collections.followup_logged' AND entity_id = $1`, [a.installment])).length).toBe(2);
    });

    it('only counts a follow-up inside the window', async () => {
      await raw(`UPDATE collection_followups SET created_at = now() - interval '3 days' WHERE installment_id = $1`, [a.installment]);
      expect((await item(F1, a.installment)).followed_up).toBe(false);
      expect((await item(F1, a.installment)).last_followup).toBeTruthy();                                // still shown as the last one
    });

    it('"Remind" queues the client reminder through the Tri-Pay outbox and by SMS and email, once a day', async () => {
      expect((await c.post(AUD, '/finance/collections/remind', { installment_id: a.installment })).status).toBe(403);
      expect((await c.post(a.other, '/finance/collections/remind', { installment_id: a.installment })).status).toBe(403);
      const r = await c.post(F1, '/finance/collections/remind', { installment_id: a.installment });
      expect(r.status).toBe(201);
      expect(r.body.channels).toEqual(['SMS', 'email']);
      const sms = await raw(`SELECT * FROM outbound_messages WHERE related_type = 'installment' AND related_id = $1 AND channel = 'sms'`, [a.installment]);
      expect(sms).toHaveLength(1);
      expect(sms[0].to_address).toBe('08071110001');
      expect(sms[0].body).toContain(a.ref);
      expect((await raw(`SELECT 1 FROM outbound_messages WHERE related_id = $1 AND channel = 'email'`, [a.installment])).length).toBe(1);
      const ob = await raw(`SELECT * FROM outbox WHERE topic = 'installment.reminder' AND payload->>'sale_ref' = $1`, [a.ref]);
      expect(ob).toHaveLength(1);
      expect(ob[0].payload).toMatchObject({ installment_seq: 1, days_overdue: 10 });
      expect((await item(F1, a.installment)).last_followup).toMatchObject({ kind: 'reminder', outcome: 'Reminder sent' });
      expect((await item(F1, a.installment)).followed_up).toBe(true);                                      // a reminder is a logged follow-up
      expect((await c.post(F1, '/finance/collections/remind', { installment_id: a.installment })).status).toBe(409);
      expect((await c.get(F1, '/integrations/outbox')).body.data.some((o: any) => o.topic === 'installment.reminder')).toBe(true);

      // not for a future installment, or a client we cannot reach
      const future = (await raw(`SELECT id FROM sale_installments WHERE sale_id = $1 AND seq = 2`, [a.sale.id]))[0].id;
      expect((await c.post(F1, '/finance/collections/remind', { installment_id: future })).status).toBe(409);
      const b = await newSale('Collect Beta', '08071110002', 21, overdueAt(5));
      await raw(`UPDATE clients SET phone = NULL, email = NULL WHERE id = $1`, [b.client_id]);
      expect((await c.post(F1, '/finance/collections/remind', { installment_id: b.installment })).status).toBe(422);
    });

    it('the sweep creates one follow-up task, then escalates by days overdue to the manager, the HOD and a default review', async () => {
      const t = await newSale('Collect Gamma', '08071110003', 22, overdueAt(10));         // 10 days: HOD alert
      const old = await newSale('Collect Delta', '08071110004', 23, overdueAt(100));      // 100 days: default review
      expect((await c.post(S1, '/finance/collections/run')).status).toBe(403);
      const first = await c.post(F1, '/finance/collections/run');
      expect(first.status).toBe(201);
      expect(first.body.created).toBeGreaterThanOrEqual(2);
      expect(first.body.escalated).toBeGreaterThanOrEqual(2);
      expect(first.body.default_reviews).toBeGreaterThanOrEqual(1);
      const again = await c.post(F1, '/finance/collections/run');
      expect(again.body).toMatchObject({ created: 0, escalated: 0, default_reviews: 0 });                 // idempotent

      const tasks = (await c.get(COO, '/tasks?linked_type=installment')).body.data.filter((x: any) => x.title.includes('Collect Gamma'));
      expect(tasks).toHaveLength(1);
      expect(tasks[0]).toMatchObject({ priority: 'high', escalation_level: 2 });
      const row = await item(F1, t.installment);
      expect(row).toMatchObject({ level: 2, stage: 'hod_alert', stage_label: 'HOD alert', task: { status: 'open' } });
      const hodNote = (await c.get(HOD, '/notifications')).body.data.filter((n: any) => n.type === 'collections.escalated' && n.title.includes('Collect Gamma'));
      expect(hodNote).toHaveLength(1);
      const log = (await c.get(F1, `/finance/collections/installments/${t.installment}/history`)).body.data;
      expect(log.find((x: any) => x.kind === 'escalation')).toMatchObject({ level: 2, outcome: 'HOD alert' });

      const dr = await item(F1, old.installment);
      expect(dr).toMatchObject({ level: 3, stage: 'default_review', bucket: '90_plus' });
      const reviews = (await c.get(COO, '/tasks?linked_type=default_review')).body.data.filter((x: any) => x.title.includes('Collect Delta'));
      expect(reviews).toHaveLength(1);
      expect(reviews[0]).toMatchObject({ priority: 'urgent' });
      expect((await c.get(COO, '/notifications')).body.data.some((n: any) => n.type === 'collections.default_review' && n.title.includes('Collect Delta'))).toBe(true);
      expect((await c.get(OPS, '/notifications')).body.data.some((n: any) => n.type === 'collections.default_review' && n.title.includes('Collect Delta'))).toBe(true);
    });

    it('holds escalation while a promise to pay is in date, and flags it once it is broken', async () => {
      const p = await newSale('Collect Epsilon', '08071110005', 24, overdueAt(12));
      const promised = await c.post(F1, '/finance/collections/followups', { installment_id: p.installment, outcome: 'Promise to pay', promised_date: day(5), note: 'Will pay on the 5th' });
      expect(promised.status).toBe(201);
      expect(promised.body.promised_date).toBe(day(5));
      await c.post(F1, '/finance/collections/run');
      let log = (await c.get(F1, `/finance/collections/installments/${p.installment}/history`)).body.data;
      expect(log.some((x: any) => x.kind === 'escalation')).toBe(false);                                // held
      expect((await c.get(COO, '/tasks?linked_type=installment')).body.data.some((x: any) => x.title.includes('Collect Epsilon'))).toBe(false);   // and no task while followed up
      expect((await item(F1, p.installment)).promise_date).toBe(day(5));

      await raw(`UPDATE collection_followups SET promised_date = $2 WHERE installment_id = $1 AND kind = 'followup'`, [p.installment, day(-1)]);
      const r = await c.post(F1, '/finance/collections/run');
      expect(r.body.broken_promises).toBeGreaterThanOrEqual(1);
      log = (await c.get(F1, `/finance/collections/installments/${p.installment}/history`)).body.data;
      expect(log.some((x: any) => x.kind === 'system' && x.outcome === 'Promise broken')).toBe(true);
      expect(log.some((x: any) => x.kind === 'escalation' && x.level === 2)).toBe(true);                 // escalation resumes
      expect((await c.get(p.owner, '/notifications')).body.data.some((n: any) => n.type === 'collections.promise_broken' && n.title.includes('Collect Epsilon'))).toBe(true);
      expect((await c.post(F1, '/finance/collections/run')).body.broken_promises).toBe(0);
      expect((await item(F1, p.installment)).promise_date).toBeNull();
    });

    it('leaves paid installments out', async () => {
      const d = await newSale('Collect Zeta', '08071110006', 25, overdueAt(8));
      expect(await item(F1, d.installment)).toBeTruthy();
      await raw(`UPDATE sale_installments SET paid_kobo = amount_kobo WHERE id = $1`, [d.installment]);
      expect(await item(F1, d.installment)).toBeUndefined();
      expect((await c.post(F1, '/finance/collections/remind', { installment_id: d.installment })).status).toBe(409);
    });
  });
});
