import { boot, Ctx, simpleRequisitionChain } from './helpers';

/** Endpoints the finance and accounting screens rely on. */
describe('Web interface: finance and accounting', () => {
  let c: Ctx;
  const F1 = 'finance1@triconna.demo', F2 = 'finance2@triconna.demo';
  beforeAll(async () => { c = await boot(); await simpleRequisitionChain(c); });
  afterAll(async () => { await c.app.close(); });

  it('lists payments with the client, and an offline payment with its approval and recorder', async () => {
    const r = await c.get(F1, '/finance/payments');
    expect(r.status).toBe(200);
    const off = r.body.data.find((p: any) => p.channel !== 'tripay' && p.status === 'pending');
    const f1 = (await c.get(F1, '/me')).body;
    expect(off).toMatchObject({ approval_status: 'pending', recorded_by: f1.id ?? f1.user?.id, approval_steps: 1 });
    expect(off.approval_id).toBeTruthy();
    expect(r.body.data[0].client_id).toBeTruthy();
    // the second officer confirms it through the approval
    expect((await c.post(F1, `/approvals/${off.approval_id}/approve`, {})).status).toBe(403);
    expect((await c.post(F2, `/approvals/${off.approval_id}/approve`, {})).status).toBe(201);
    const after = (await c.get(F1, '/finance/payments')).body.data.find((p: any) => p.id === off.id);
    expect(after.status).toBe('confirmed');
  });

  it('lets finance officers play Tri-Pay in demo mode: a payment is confirmed or rejected', async () => {
    const sale = (await c.get(F1, '/finance/payments')).body.data[0].sale_no;
    expect((await c.post('sales1@triconna.demo', '/integrations/tripay-mock/payment', { sale_ref: sale, amount_kobo: 1000 })).status).toBe(403);
    expect((await c.post(F1, '/integrations/tripay-mock/payment', { sale_ref: sale, amount_kobo: 1000 })).status).toBe(201);
    expect((await c.post(F1, '/integrations/tripay-mock/payment', { sale_ref: sale, amount_kobo: 2000 })).status).toBe(201);
    const pend = (await c.get(F1, '/finance/payments?status=pending')).body.data.filter((p: any) => p.channel === 'tripay' && p.external_ref.startsWith('TP-PAY-') && !p.external_ref.includes('SEED'));
    expect(pend).toHaveLength(2);
    expect((await c.post(F2, '/integrations/tripay-mock/confirm', { payment_id: pend[0].external_ref })).status).toBe(201);
    expect((await c.post(F2, '/integrations/tripay-mock/reject', { payment_id: pend[1].external_ref, reason: 'No such transfer' })).status).toBe(201);
    const all = (await c.get(F1, '/finance/payments')).body.data;
    expect(all.find((p: any) => p.id === pend[0].id).status).toBe('confirmed');
    expect(all.find((p: any) => p.id === pend[1].id)).toMatchObject({ status: 'rejected', reject_reason: 'No such transfer' });
  });

  it('shows the Tri-Pay message log to finance, not to sales', async () => {
    expect((await c.get(F1, '/integrations/inbound')).body.data.length).toBeGreaterThan(0);
    expect((await c.get(F1, '/integrations/outbox')).status).toBe(200);
    expect((await c.get('sales1@triconna.demo', '/integrations/inbound')).status).toBe(403);
  });

  it('lists commissions with sale details and pays an approved one to the ledger', async () => {
    const sale = (await c.get(F1, '/finance/payments')).body.data[0].sale_no;
    await c.webhook('commission.approved', { commission_id: 'COM-WEB-1', sale_ref: sale, realtor_ref: 'TARP-X', amount_kobo: 12345 });
    const com = (await c.get(F1, '/finance/commissions')).body.data.find((x: any) => x.external_ref === 'COM-WEB-1');
    expect(com).toMatchObject({ status: 'approved', sale_no: sale });
    expect(com.sale_price_kobo).toBeGreaterThan(0);
    expect((await c.post('auditor@triconna.demo', `/finance/commissions/${com.id}/pay`)).status).toBe(403);
    expect((await c.post(F1, `/finance/commissions/${com.id}/pay`)).body).toMatchObject({ status: 'paid' });
    expect((await c.post(F1, `/finance/commissions/${com.id}/pay`)).status).toBe(409);
    const js = (await c.get(F1, '/accounting/journals?source_type=commission_paid')).body.data;
    expect(js.find((j: any) => j.source_id === com.id).lines.map((l: any) => l.code).sort()).toEqual(['1010', '2040']);
  });

  it('lists manual journals awaiting approval, with line notes, and returns more journals on request', async () => {
    const mj = await c.post(F1, '/accounting/manual-journals', { entry_date: new Date().toISOString().slice(0, 10), memo: 'Web accrual', lines: [{ account_code: '6200', debit_kobo: 500, memo: 'Finance' }, { account_code: '1010', credit_kobo: 500 }] });
    expect(mj.status).toBe(201);
    const list = (await c.get(F1, '/accounting/manual-journals')).body.data;
    expect(list.find((m: any) => m.id === mj.body.id)).toMatchObject({ status: 'pending', approval_id: mj.body.approval_request_id, journal_id: null });
    expect((await c.get(F1, '/accounting/journals?limit=1')).body.data).toHaveLength(1);
    expect((await c.get(F1, '/accounting/journals?limit=2000')).body.data[0].lines[0]).toHaveProperty('memo');
  });

  it('gives requisitions the department and approval, and lets finance run the collections sweep', async () => {
    const reqs = (await c.get(F1, '/requisitions')).body.data;
    expect(reqs[0].department_name).toBeTruthy();
    expect(reqs[0].approval_id).toBeTruthy();
    expect((await c.post(F1, '/finance/collections/run')).status).toBe(201);
    expect((await c.post('sales1@triconna.demo', '/finance/collections/run')).status).toBe(403);
  });
});
