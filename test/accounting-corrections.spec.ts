import { boot, Ctx, simpleRequisitionChain } from './helpers';

/** The accountant's corrections: client statements live in Customer Experience, requisitions can be edited until approved, expenses fill themselves in. */
const N = (n: number) => n * 100;
const FIN1 = 'finance1@triconna.demo', FIN2 = 'finance2@triconna.demo', CX = 'cx@triconna.demo', STAFF = 'staff@triconna.demo', MGR = 'sales.manager@triconna.demo', HOD = 'hod.sales@triconna.demo', SALES = 'sales1@triconna.demo';

describe('Corrections: client statements, editable requisitions, the expenses list', () => {
  let c: Ctx;
  beforeAll(async () => { c = await boot(); await simpleRequisitionChain(c); });
  afterAll(async () => { await c.app.close(); });
  const approve = (id: string, who: string) => c.post(who, `/approvals/${id}/approve`, {});

  it('a client statement of account is on the client profile for Customer Experience, as a view, a PDF and an email', async () => {
    const sale = (await c.get(FIN1, '/accounting/receivables/contracts')).body.data.find((x: any) => Number(x.paid_kobo) > 0);
    const id = sale.client_id;
    const st = await c.get(CX, `/cx/clients/${id}/statement`);
    expect(st.status).toBe(200); expect(st.body.client.id).toBe(id); expect(st.body.lines.length).toBeGreaterThan(0);
    expect((await c.get(STAFF, `/cx/clients/${id}/statement`)).status).toBe(403);
    const pdf = await c.http.get(`/cx/clients/${id}/statement/pdf`).set('authorization', `Bearer ${await c.as(CX)}`).buffer(true).parse((res, cb) => { const d: Buffer[] = []; res.on('data', (x: Buffer) => d.push(x)); res.on('end', () => cb(null, Buffer.concat(d))); });
    expect(pdf.status).toBe(200); expect(String(pdf.headers['content-type'])).toContain('application/pdf'); expect(Buffer.from(pdf.body).subarray(0, 4).toString()).toBe('%PDF');
    const mail = await c.post(CX, `/cx/clients/${id}/statement/email`, {});
    expect([201, 422]).toContain(mail.status);                                                                                  // 422 only when the client has no email address
    expect((await c.post(STAFF, `/cx/clients/${id}/statement/email`, {})).status).toBe(403);
  });

  it('a requisition can be edited until it is approved, and the approval starts again on the new amount', async () => {
    const r = await c.post(HOD, '/requisitions', { title: 'Site fencing', amount_kobo: N(150_000), category: 'Site works', items: [{ description: 'Fence', quantity: 1, unit_cost_kobo: N(150_000) }] });
    expect(r.status).toBe(201); const first = r.body.approval_request_id;
    expect((await c.put(SALES, `/requisitions/${r.body.id}`, { amount_kobo: N(1) })).status).toBe(403);                         // not theirs
    const e = await c.put(HOD, `/requisitions/${r.body.id}`, { title: 'Site fencing, both sides', amount_kobo: N(450_000), items: [{ description: 'Fence', quantity: 3, unit_cost_kobo: N(150_000) }] });
    expect(e.status).toBe(200); expect(e.body).toMatchObject({ title: 'Site fencing, both sides', status: 'pending' }); expect(Number(e.body.amount_kobo)).toBe(N(450_000));
    expect(e.body.approval_request_id).not.toBe(first);
    expect((await approve(first, FIN1)).status).toBeGreaterThanOrEqual(400);                                                    // the old request is closed
    const fresh = (await c.get(FIN1, '/approvals')).body;                                                                       // the new one is the one waiting
    expect(JSON.stringify(fresh)).toContain(e.body.approval_request_id);
    let a = await approve(e.body.approval_request_id, FIN1);
    while (a.status === 201 && a.body.status === 'pending') a = await approve(e.body.approval_request_id, 'coo@triconna.demo');
    expect((await c.get(FIN1, `/requisitions/${r.body.id}`)).body.status).toBe('approved');
    expect((await c.put(HOD, `/requisitions/${r.body.id}`, { amount_kobo: N(1) })).status).toBe(409);                           // approved: no more edits
  });

  it('lists every expense in a period by itself, with where it came from, and only for those who can see accounting', async () => {
    const to = new Date().toISOString().slice(0, 10);
    expect((await c.get(STAFF, `/accounting/expenses/all?from=2020-01-01&to=${to}`)).status).toBe(403);
    const all = (await c.get(FIN1, `/accounting/expenses/all?from=2020-01-01&to=${to}`)).body;
    expect(all.data.length).toBeGreaterThan(0);
    expect(all.total_kobo).toBe(all.data.reduce((s: number, r: any) => s + r.amount_kobo, 0));
    expect(all.data[0]).toEqual(expect.objectContaining({ journal_no: expect.any(String), source_label: expect.any(String), account_name: expect.any(String) }));
    expect(all.by_account.reduce((s: number, x: any) => s + x.amount_kobo, 0)).toBe(all.total_kobo);
    expect(all.data.every((r: any) => r.source_type !== 'year_end_close')).toBe(true);
  });

  describe('manual journals (spec 7.2)', () => {
    const COO = 'coo@triconna.demo';
    const lastMonth = () => { const d = new Date(); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() - 1); d.setUTCDate(15); return d.toISOString().slice(0, 10); };
    const lines = (a: string, b: string, amt: number, extra: any = {}) => [{ account_code: a, debit_kobo: amt, credit_kobo: 0, memo: 'line note', ...extra }, { account_code: b, debit_kobo: 0, credit_kobo: amt }];
    const codes = async () => { const accts = (await c.get(FIN1, '/accounting/accounts')).body.data; const exp = accts.find((a: any) => a.type === 'expense' && !a.is_control); const cash = accts.find((a: any) => a.type === 'asset' && !a.is_control); const ctl = accts.find((a: any) => a.is_control); return { exp: exp.code, cash: cash.code, ctl: ctl.code }; };
    const approveAll = async (reqId: string) => { let a = await approve(reqId, FIN2); let g = 0; while (a.status === 201 && a.body.status === 'pending' && g++ < 5) a = await approve(reqId, COO); return a; };

    it('a draft is saved without balancing, edited, submitted and then cannot be deleted', async () => {
      const { exp, cash } = await codes();
      const dep = (await c.get(FIN1, '/org/departments').catch(() => ({ body: {} } as any))).body;
      const d = await c.post(FIN1, '/accounting/manual-journals', { entry_date: lastMonth(), memo: 'Accrue site rent', reference: 'INV-77', draft: true, lines: [{ account_code: exp, debit_kobo: N(5000), credit_kobo: 0, memo: 'rent' }, { account_code: cash, debit_kobo: 0, credit_kobo: N(4000) }] });
      expect(d.status).toBe(201); expect(d.body).toMatchObject({ status: 'draft', reference: 'INV-77', kind: 'normal' });
      expect((await c.post(FIN1, `/accounting/manual-journals/${d.body.id}/submit`, {})).status).toBe(400);                  // still out of balance
      const e = await c.put(FIN1, `/accounting/manual-journals/${d.body.id}`, { lines: lines(exp, cash, N(5000)), memo: 'Accrue site rent for the month' });
      expect(e.status).toBe(200); expect(e.body.memo).toBe('Accrue site rent for the month');
      expect((await c.put(SALES, `/accounting/manual-journals/${d.body.id}`, { memo: 'Hijack' })).status).toBe(403);
      const sub = await c.post(FIN1, `/accounting/manual-journals/${d.body.id}/submit`, {});
      expect(sub.status).toBe(201); expect(sub.body.status).toBe('pending');
      expect((await c.delete(FIN1, `/accounting/manual-journals/${d.body.id}`)).status).toBe(409);                              // submitted: it stays on the record
      const gone = await c.post(FIN1, '/accounting/manual-journals', { entry_date: lastMonth(), memo: 'Scrap this', draft: true, lines: lines(exp, cash, N(10)) });
      expect((await c.delete(FIN1, `/accounting/manual-journals/${gone.body.id}`)).status).toBe(200);
      void dep;
    });

    it('a journal may carry an estate and a department on each line, and a reference', async () => {
      const { exp, cash } = await codes();
      const est = (await c.get(FIN1, '/estates')).body; const e0 = (est.data ?? est)[0];
      const j = await c.post(FIN1, '/accounting/manual-journals', { entry_date: lastMonth(), memo: 'Estate marketing', reference: 'MKT-1', lines: lines(exp, cash, N(300), { estate_id: e0?.id }) });
      expect(j.status).toBe(201); expect(j.body.status).toBe('pending');
      expect((await approveAll(j.body.approval_request_id)).status).toBe(201);
      const list = (await c.get(FIN1, '/accounting/manual-journals')).body.data.find((m: any) => m.id === j.body.id);
      expect(list).toMatchObject({ status: 'posted', reference: 'MKT-1' }); expect(list.lines[0].estate_id).toBe(e0?.id);
    });

    it('a reversing journal posts its opposite by itself, and a recurring one sets up a monthly template', async () => {
      const { exp, cash } = await codes();
      const r = await c.post(FIN1, '/accounting/manual-journals', { entry_date: lastMonth(), memo: 'Accrued audit fee', kind: 'reversing', lines: lines(exp, cash, N(700)) });
      expect(r.status).toBe(201); expect((await approveAll(r.body.approval_request_id)).status).toBe(201);
      const before = (await c.get(FIN1, '/accounting/journals?limit=2000')).body.data.length;
      const run = await c.post(FIN1, '/accounting/recurring/run-due', {});
      expect(run.status).toBe(201); expect(run.body.reversals).toBeGreaterThanOrEqual(1);
      const after = (await c.get(FIN1, '/accounting/journals?limit=2000')).body.data;
      expect(after.length).toBeGreaterThan(before);
      const orig = (await c.get(FIN1, '/accounting/manual-journals')).body.data.find((m: any) => m.id === r.body.id);
      expect(after.some((j: any) => j.source_type === 'reversal' && j.reverses_id === orig.journal_id)).toBe(true);
      expect((await c.post(FIN1, '/accounting/recurring/run-due', {})).body.reversals).toBe(0);                                  // only once

      const until = new Date(); until.setUTCFullYear(until.getUTCFullYear() + 1);
      const rec = await c.post(FIN1, '/accounting/manual-journals', { entry_date: lastMonth(), memo: 'Monthly insurance', kind: 'recurring', repeat_until: until.toISOString().slice(0, 10), lines: lines(exp, cash, N(40)) });
      expect((await approveAll(rec.body.approval_request_id)).status).toBe(201);
      const tpl = (await c.get(FIN1, '/accounting/recurring')).body.data.find((t: any) => t.name === 'Monthly insurance');
      expect(tpl).toMatchObject({ kind: 'journal', frequency: 'monthly' });
    });

    it('control accounts are refused for ordinary officers and allowed for an administrator with the reopen right', async () => {
      const { cash, ctl } = await codes();
      const refused = await c.post(FIN1, '/accounting/manual-journals', { entry_date: lastMonth(), memo: 'Fix control', lines: lines(ctl, cash, N(5)) });
      expect(refused.status).toBe(422); expect(JSON.stringify(refused.body)).toMatch(/control account/i);
      const ok = await c.post('admin@triconna.demo', '/accounting/manual-journals', { entry_date: lastMonth(), memo: 'Fix control, executive override', lines: lines(ctl, cash, N(5)) });
      expect(ok.status).toBe(201);
    });
  });
});
