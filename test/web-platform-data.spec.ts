import * as ExcelJS from 'exceljs';
import { boot, Ctx } from './helpers';

/** PLT-06: data administration, the Section 8.3 migration importers, integrity checks, recycle bin, client merge, exports. */
describe('Platform: data administration', () => {
  let c: Ctx;
  beforeAll(async () => { c = await boot(); });
  afterAll(async () => { await c.app.close(); });

  const buf = (r: any) => (r.body instanceof Buffer ? r.body : Buffer.from(r.text ?? ''));
  const upload = async (email: string, kind: string, file: Buffer, name: string, q = 'dry_run=true') =>
    c.http.post(`/data/import/${kind}?${q}`).set('authorization', `Bearer ${await c.as(email)}`).attach('file', file, name);
  const download = async (email: string, path: string) =>
    c.http.get(path).set('authorization', `Bearer ${await c.as(email)}`).buffer(true).parse((res, cb) => { const ch: Buffer[] = []; res.on('data', (d: Buffer) => ch.push(d)); res.on('end', () => cb(null, Buffer.concat(ch))); });
  const csv = (rows: string[][]) => Buffer.from(rows.map((r) => r.map((x) => (/[",\n]/.test(x) ? `"${x.replace(/"/g, '""')}"` : x)).join(',')).join('\n'));
  const q = (sql: string, p: any[] = []) => c.db.system(sql, p).then((r) => r.rows);

  it('imports clients with a dry run, a validation report and duplicate protection', async () => {
    const file = csv([
      ['name', 'phone', 'email'],
      ['Import Person One', '08031110001', 'one@example.com'],
      ['Import Person Two', 'p:0803 111 0002', ''],
      ['', '08031110003', ''],
      ['Bad Phone', '123', ''],
      ['Import Person One Again', '08031110001', ''],
    ]);
    const dry = await upload('admin@triconna.demo', 'clients', file, 'clients.csv');
    expect(dry.status).toBe(200);
    expect(dry.body).toMatchObject({ mode: 'dry_run', status: 'checked', total_rows: 5, error_rows: 3, ok_rows: 2, created: 0 });
    expect(dry.body.rows.filter((r: any) => r.status === 'error').map((r: any) => r.message)).toEqual(expect.arrayContaining(['Name is required', expect.stringContaining('not valid'), 'Appears twice in this file']));
    expect(await q(`SELECT 1 FROM clients WHERE name = 'Import Person One'`)).toHaveLength(0);
    const refused = await upload('admin@triconna.demo', 'clients', file, 'clients.csv', 'dry_run=false');
    expect(refused.body.status).toBe('refused');
    expect(await q(`SELECT 1 FROM clients WHERE name = 'Import Person One'`)).toHaveLength(0);
    const done = await upload('admin@triconna.demo', 'clients', file, 'clients.csv', 'dry_run=false&skip_errors=true');
    expect(done.body).toMatchObject({ status: 'imported', created: 2, skipped: 3 });
    expect((await q(`SELECT phone_norm FROM clients WHERE name = 'Import Person Two'`))[0].phone_norm).toBe('+2348031110002');
    const again = await upload('admin@triconna.demo', 'clients', csv([['name', 'phone', 'email'], ['Import Person One', '08031110001', 'new@example.com']]), 'c.csv', 'dry_run=false');
    expect(again.body).toMatchObject({ created: 0, updated: 1 });
    expect((await q(`SELECT count(*)::int AS n FROM clients WHERE phone_norm = '+2348031110001'`))[0].n).toBe(1);
    const runs = await c.get('admin@triconna.demo', '/data/imports');
    expect(runs.body.data.length).toBeGreaterThanOrEqual(4);
    expect((await c.get('admin@triconna.demo', `/data/imports/${done.body.id}`)).body.report.rows.length).toBe(5);
    expect((await q(`SELECT action FROM audit_log WHERE action LIKE 'data.import%'`)).length).toBeGreaterThan(0);
  });

  it('refuses data tools to people without the permission and bad files', async () => {
    expect((await upload('sales1@triconna.demo', 'clients', csv([['name', 'phone'], ['A', '08030000000']]), 'c.csv')).status).toBe(403);
    expect((await upload('finance1@triconna.demo', 'migration.sales', csv([['client_name']]), 'c.csv')).status).toBe(403);
    expect((await c.get('staff@triconna.demo', '/data/integrity')).status).toBe(403);
    expect((await c.get('staff@triconna.demo', '/data/export/clients')).status).toBe(403);
    expect((await c.get('finance1@triconna.demo', '/data/snapshot')).status).toBe(403);
    expect((await upload('admin@triconna.demo', 'nothing', csv([['a', 'b']]), 'c.csv')).status).toBe(404);
    expect((await c.http.post('/data/import/clients').set('authorization', `Bearer ${await c.as('admin@triconna.demo')}`)).status).toBe(400);
    expect((await upload('admin@triconna.demo', 'clients', Buffer.from('name,phone\n'), 'empty.csv')).status).toBe(400);
  });

  it('serves import templates and exports tables as CSV, Excel and JSON', async () => {
    const t = await download('admin@triconna.demo', '/data/import/migration.sales/template');
    expect(t.status).toBe(200);
    expect(buf(t).toString()).toContain('client_name,phone,email,estate,plots,payment_type,total');
    const x = await download('admin@triconna.demo', '/data/import/plots/template?format=xlsx');
    expect(buf(x).subarray(0, 2).toString()).toBe('PK');
    const csvOut = await download('admin@triconna.demo', '/data/export/plots?format=csv');
    expect(csvOut.headers['content-disposition']).toContain('plots-');
    expect(buf(csvOut).toString()).toMatch(/estate,plot_number,size_sqm,price_kobo,status/);
    const xl = await download('admin@triconna.demo', '/data/export/sales?format=xlsx');
    const wb = new ExcelJS.Workbook(); await wb.xlsx.load(buf(xl) as any);
    expect(wb.worksheets[0].rowCount).toBeGreaterThan(5);
    const js = await download('admin@triconna.demo', '/data/export/clients?format=json');
    expect(JSON.parse(buf(js).toString()).length).toBeGreaterThan(5);
    expect((await c.get('admin@triconna.demo', '/data/export/payroll')).status).toBe(404);
    expect((await c.get('admin@triconna.demo', '/data/export/clients?format=pdf')).status).toBe(400);
    expect((await c.get('auditor@triconna.demo', '/data/export/audit')).status).toBe(200);
    expect((await c.get('auditor@triconna.demo', '/data/export')).body.data.map((e: any) => e.key)).toContain('audit');
    expect((await c.get('admin@triconna.demo', '/data/exports')).body.data.length).toBeGreaterThan(0);
  });

  it('migrates the Land Allocation Database: splits "20 & 25", creates estates, keeps owners and prices as claims', async () => {
    const file = csv([
      ['Estate', 'Plot No', 'Size', 'Status', 'Owner', 'Price Sold', 'Documentation Status'],
      ['Migration Gardens', '20 & 25', '500', 'Sold', 'Ngozi Eze', '9000000', 'Pending'],
      ['Migration Gardens', '21', '450 sqm', 'Available', '', '', ''],
      ['Migration Gardens', '22', '450', 'Reserved', '', '', ''],
      ['Migration Gardens', '23', '450', 'Sold', 'Tunde Bello', '4,000,000', 'Issued'],
      ['Migration Gardens', '21', '450', 'Available', '', '', ''],
      ['Migration Gardens', '24', 'abc', 'Available', '', '', ''],
      ['Migration Gardens', '26', '450', 'Maybe', '', '', ''],
      ['Migration Gardens', '27', '450', 'Sold', 'Broken', '#N/A', ''],
    ]);
    const dry = await upload('admin@triconna.demo', 'migration.plots', file, 'allocation.csv');
    expect(dry.status).toBe(200);
    expect(dry.body.total_rows).toBe(9);          // 20 and 25 are separate rows
    expect(dry.body.summary.estates_to_create).toEqual(['Migration Gardens']);
    expect(dry.body.rows.find((r: any) => r.label === 'Migration Gardens 25')).toMatchObject({ status: 'warning' });
    const errors = dry.body.rows.filter((r: any) => r.status === 'error').map((r: any) => r.message);
    expect(errors).toEqual(expect.arrayContaining(['This plot appears twice in the file', expect.stringContaining('Size'), expect.stringContaining('Status')]));
    expect(await q(`SELECT 1 FROM estates WHERE name = 'Migration Gardens'`)).toHaveLength(0);

    const done = await upload('admin@triconna.demo', 'migration.plots', file, 'allocation.csv', 'dry_run=false&skip_errors=true');
    expect(done.body.status).toBe('imported');
    const plots = await q(`SELECT p.plot_number, p.status, p.size_sqm FROM plots p JOIN estates e ON e.id = p.estate_id WHERE e.name = 'Migration Gardens' ORDER BY p.plot_number::int`);
    expect(plots.map((p) => `${p.plot_number}:${p.status}`)).toEqual(['20:allocated', '21:available', '22:reserved', '23:allocated', '25:allocated']);
    expect(Number(plots.find((p) => p.plot_number === '22').size_sqm)).toBe(450);
    expect((await q(`SELECT count(*)::int AS n FROM reservations r JOIN plots p ON p.id = r.plot_id WHERE p.plot_number = '22' AND r.status = 'active' AND r.deposit_confirmed`))[0].n).toBe(1);
    const claims = await q(`SELECT p.plot_number, c.owner_name, c.price_sold_kobo, c.sheet_status FROM migration_plot_claims c JOIN plots p ON p.id = c.plot_id ORDER BY p.plot_number`);
    expect(claims.find((x) => x.plot_number === '20')).toMatchObject({ owner_name: 'Ngozi Eze', price_sold_kobo: 450000000 });   // shared equally
    expect(claims.find((x) => x.plot_number === '23').price_sold_kobo).toBe(400000000);
    // safe to run again
    const again = await upload('admin@triconna.demo', 'migration.plots', file, 'allocation.csv', 'dry_run=false&skip_errors=true');
    expect(again.body.created).toBe(0);
    expect((await q(`SELECT count(*)::int AS n FROM estates WHERE name = 'Migration Gardens'`))[0].n).toBe(1);
  });

  it('migrates the Client Payment Tracker: clients, one sale per plot, an opening payment, ledger and Tri-Pay events, no messages to clients', async () => {
    const file = csv([
      ['Client Name', 'Phone', 'Email', 'Estate', 'Plots', 'Payment Type', 'Total', 'Deposit', 'Amount Paid', 'Balance', 'Status', 'Realtor', 'Lead Source', 'Documentation Status', 'Date'],
      ['Ngozi Eze', 'p:08037770001', 'ngozi@example.com', 'Migration Gardens', '20 & 25', '6 months', '₦9,000,000', '2,000,000', '3,500,000', '5,500,000', 'Active', 'Unknown Agent', 'Instagram', 'Pending', '2026-03-14'],
      ['Tunde Bello', '08037770002', '', 'Migration Gardens', '23', 'Outright', '4000000', '4000000', '4000000', '0', 'Paid', '', 'Referral', 'Issued', '14/02/2026'],
      ['Nobody', '08037770003', '', 'Migration Gardens', '99', '3 months', '1000000', '0', '0', '', '', '', '', '', ''],
      ['Over Payer', '08037770004', '', 'Migration Gardens', '21', '12 months', '1000000', '0', '2000000', '', '', '', '', '', ''],
      ['Odd Plan', '08037770005', '', 'Migration Gardens', '21', 'weekly', '1000000', '0', '0', '', '', '', '', '', ''],
      ['Bad Estate', '08037770006', '', 'Nowhere Estate', '1', 'Outright', '1000000', '0', '0', '', '', '', '', '', ''],
    ]);
    const dry = await upload('admin@triconna.demo', 'migration.sales', file, 'tracker.csv');
    expect(dry.status).toBe(200);
    expect(dry.body.error_rows).toBe(4);
    expect(dry.body.summary).toMatchObject({ contract_value_kobo: 1300000000, paid_kobo: 750000000, matched_to_allocation_database: 3 });
    expect(await q(`SELECT 1 FROM sales WHERE client_id IN (SELECT id FROM clients WHERE name = 'Ngozi Eze')`)).toHaveLength(0);

    const before = (await q(`SELECT count(*)::int AS n FROM outbound_messages WHERE channel IN ('sms','email') AND client_id IS NOT NULL`))[0].n;
    const done = await upload('admin@triconna.demo', 'migration.sales', file, 'tracker.csv', 'dry_run=false&skip_errors=true');
    expect(done.body).toMatchObject({ status: 'imported', created: 3 });
    const sales = await q(`SELECT s.sale_no, s.price_kobo, s.deposit_kobo, s.paid_kobo, s.status, s.plan_name, s.realtor_ref, p.plot_number, p.status AS plot_status, cl.name, cl.phone_norm
      FROM sales s JOIN plots p ON p.id = s.plot_id JOIN clients cl ON cl.id = s.client_id WHERE cl.name IN ('Ngozi Eze','Tunde Bello') ORDER BY p.plot_number::int`);
    expect(sales.map((s) => `${s.name}|${s.plot_number}|${s.price_kobo}|${s.paid_kobo}|${s.plot_status}`)).toEqual([
      'Ngozi Eze|20|450000000|175000000|allocated', 'Tunde Bello|23|400000000|400000000|documented', 'Ngozi Eze|25|450000000|175000000|allocated']);
    expect(sales[0]).toMatchObject({ phone_norm: '+2348037770001', plan_name: '6 months', realtor_ref: 'Unknown Agent' });
    // the opening payment is confirmed and posted: receivable (sale) then bank (payment)
    const pays = await q(`SELECT cp.external_ref, cp.status, cp.amount_kobo FROM client_payments cp JOIN sales s ON s.id = cp.sale_id WHERE s.sale_no = $1`, [sales[0].sale_no]);
    expect(pays).toEqual([{ external_ref: `MIG-${sales[0].sale_no}`, status: 'confirmed', amount_kobo: 175000000 }]);
    expect((await q(`SELECT count(*)::int AS n FROM journals WHERE source_type IN ('sale','client_payment') AND memo LIKE '%' || $1 || '%'`, [sales[0].sale_no]))[0].n).toBe(2);
    expect(Number((await q(`SELECT sum(l.debit_kobo - l.credit_kobo) AS d FROM journal_lines l`))[0].d)).toBe(0);
    // attribution: a won lead carries the lead source
    expect((await q(`SELECT source FROM leads WHERE name = 'Ngozi Eze' AND stage_key = 'won'`)).map((r) => r.source)).toContain('instagram');
    // Tri-Pay is told, with the opening payment, so it can build the remaining schedule
    const ev = await q(`SELECT payload FROM outbox WHERE topic = 'sale.created' AND payload->>'sale_ref' = $1`, [sales[0].sale_no]);
    expect(ev[0].payload).toMatchObject({ migrated: true, plan_months: 6, opening_payment: { amount_kobo: 175000000, paid_on: '2026-03-14' } });
    // clients are not messaged about milestones that happened before Tri-Pay
    expect((await q(`SELECT count(*)::int AS n FROM outbound_messages WHERE channel IN ('sms','email') AND client_id IS NOT NULL`))[0].n).toBe(before);
    // a plot can only be sold once
    const twice = await upload('admin@triconna.demo', 'migration.sales', file, 'tracker.csv', 'dry_run=false&skip_errors=true');
    expect(twice.body.created).toBe(0);
    expect((await q(`SELECT count(*)::int AS n FROM clients WHERE name = 'Ngozi Eze'`))[0].n).toBe(1);
  });

  it('migrates the TARP Community General Sheet from an Excel workbook: strips p:, drops tests and duplicates, sends associates to Tri-Pay', async () => {
    const wb = new ExcelJS.Workbook();
    const entry = wb.addWorksheet('Entry - Referral'); entry.addRow(['Name', 'Phone', 'Email', 'Referral Code']);
    entry.addRow(['Kemi Ade', 'p:08035550001', 'kemi@example.com', '']); entry.addRow(['Test User', 'p:0000000000', '', '']); entry.addRow(['Dup Person', 'p:08035550002', '', '']); entry.addRow(['No Phone', '', '', '']);
    const gen = wb.addWorksheet('Entry - General'); gen.addRow(['Name', 'Phone']); gen.addRow(['Dup Person', '0803 555 0002']); gen.addRow(['Seun Ola', 8035550003]);
    const onb = wb.addWorksheet('Onboarding Status'); onb.addRow(['Name', 'Phone', 'Form B', 'CBT', 'Site Tour']); onb.addRow(['Seun Ola', 'p:08035550003', 'Yes', 'Done', 'No']);
    const assoc = wb.addWorksheet('Associates'); assoc.addRow(['Name', 'Phone', 'Email']); assoc.addRow(['Ada Associate', 'p:08035550004', 'ada@example.com']);
    const mav = wb.addWorksheet('Mavericks'); mav.addRow(['Name', 'Phone', 'Email']); mav.addRow(['Mo Maverick', 'p:08035550005', '']);
    const file = Buffer.from(await wb.xlsx.writeBuffer());
    const dry = await upload('admin@triconna.demo', 'migration.realtors', file, 'tarp.xlsx');
    expect(dry.status).toBe(200);
    expect(dry.body.summary).toMatchObject({ test_rows_removed: 1, duplicates_removed: 2, realtors: 5, by_tab: { entry: 2, onboarding: 1, associate: 1, maverick: 1 } });
    expect(dry.body.rows.some((r: any) => r.status === 'error' && /No Phone/.test(r.label))).toBe(true);
    const done = await upload('admin@triconna.demo', 'migration.realtors', file, 'tarp.xlsx', 'dry_run=false&skip_errors=true');
    expect(done.body.status).toBe('imported');
    const rs = await q(`SELECT name, phone, phone_norm, stage, source FROM realtors WHERE phone_norm LIKE '+23480355500%' ORDER BY phone_norm`);
    expect(rs.map((r) => `${r.name}:${r.stage}:${r.source}`)).toEqual(['Kemi Ade:entry_registered:referral', 'Dup Person:entry_registered:referral', 'Seun Ola:onboarding:organic', 'Ada Associate:inducted:organic', 'Mo Maverick:maverick:organic']);
    expect(rs.every((r) => !/^p:/i.test(r.phone))).toBe(true);
    expect((await q(`SELECT item_key FROM onboarding_items WHERE realtor_id = (SELECT id FROM realtors WHERE phone_norm = '+2348035550003') ORDER BY 1`)).map((r) => r.item_key)).toEqual(['cbt_1', 'form_b']);
    const ev = await q(`SELECT payload FROM outbox WHERE topic = 'realtor.inducted' AND payload->>'migrated' = 'true'`);
    expect(ev.map((e) => e.payload.name).sort()).toEqual(['Ada Associate', 'Mo Maverick']);
    const again = await upload('admin@triconna.demo', 'migration.realtors', file, 'tarp.xlsx', 'dry_run=false&skip_errors=true');
    expect(again.body.created).toBe(0);
  });

  it('reconciles the two sheets: counts by estate and the differences between them', async () => {
    const r = await c.get('admin@triconna.demo', '/data/migration/reconciliation');
    expect(r.status).toBe(200);
    const mg = r.body.estates.find((e: any) => e.name === 'Migration Gardens');
    expect(mg).toMatchObject({ plots: 5, available: 1, reserved: 1, sold: 3 });
    expect(Number(mg.contract_value_kobo)).toBe(1300000000);
    expect(Number(mg.paid_kobo)).toBe(750000000);
    expect(Number(mg.balance_kobo)).toBe(550000000);
    expect(r.body.totals.balance_kobo).toBe(r.body.totals.contract_value_kobo - r.body.totals.paid_kobo);
    expect(r.body.issues.map((i: any) => i.key)).toEqual(expect.arrayContaining(['sold_no_sale', 'claim_not_sold', 'price_differs', 'owner_differs']));
    expect((await c.get('sales1@triconna.demo', '/data/migration/reconciliation')).status).toBe(403);
  });

  it('runs the integrity checks on the server and finds a planted problem', async () => {
    const r = await c.get('admin@triconna.demo', '/data/integrity');
    expect(r.status).toBe(200);
    expect(r.body.checks.map((x: any) => x.key)).toEqual(expect.arrayContaining(['double_allocation', 'overpaid', 'paid_differs', 'payment_without_journal', 'duplicate_clients', 'trial_balance']));
    expect(r.body.checks.find((x: any) => x.key === 'trial_balance').count).toBe(0);
    expect(r.body.checks.find((x: any) => x.key === 'duplicate_clients').count).toBeGreaterThanOrEqual(1);
    // plant one: a sold plot nobody bought
    await q(`UPDATE plots SET status = 'allocated' WHERE id = (SELECT id FROM plots WHERE status = 'available' ORDER BY plot_number LIMIT 1)`);
    const r2 = await c.get('auditor@triconna.demo', '/data/integrity');
    expect(r2.status).toBe(200);
    expect(r2.body.checks.find((x: any) => x.key === 'sold_without_sale').count).toBeGreaterThan(r.body.checks.find((x: any) => x.key === 'sold_without_sale').count);
    expect(r2.body.failing).toBeGreaterThan(0);
  });

  it('merges duplicate clients by phone, moving their records and keeping the history', async () => {
    const dups = (await c.get('admin@triconna.demo', '/data/duplicates/clients')).body.data;
    const g = dups.find((x: any) => x.clients.some((k: any) => k.name === 'Zainab Okonkwo'));
    expect(g.clients).toHaveLength(2);
    const keep = g.clients.find((k: any) => k.phone_norm), dup = g.clients.find((k: any) => !k.phone_norm);
    await q(`INSERT INTO interactions (company_id, client_id, type, summary) VALUES ((SELECT company_id FROM clients WHERE id = $1), $1, 'note', 'Called about the survey')`, [dup.id]);
    await q(`INSERT INTO tickets (company_id, ticket_no, channel, subject, client_id) VALUES ((SELECT company_id FROM clients WHERE id = $1), 'TKT-MERGE-1', 'phone', 'Merge test', $1)`, [dup.id]);
    const r = await c.post('admin@triconna.demo', '/data/merge/clients', { keep_id: keep.id, merge_ids: [dup.id], reason: 'Same person, two spellings of the number' });
    expect([r.status, r.body.message]).toEqual([200, undefined]);
    expect(r.body.merged[0].moved).toMatchObject({ interactions: 1, tickets: 1 });
    expect((await q(`SELECT count(*)::int AS n FROM interactions WHERE client_id = $1`, [keep.id]))[0].n).toBe(1);
    expect((await q(`SELECT deleted_at IS NOT NULL AS gone FROM clients WHERE id = $1`, [dup.id]))[0].gone).toBe(true);
    expect((await c.get('admin@triconna.demo', '/data/duplicates/clients')).body.data.some((x: any) => x.clients.some((k: any) => k.name === 'Zainab Okonkwo'))).toBe(false);
    expect((await q(`SELECT action, meta FROM audit_log WHERE action = 'client.merged' ORDER BY id DESC LIMIT 1`))[0].meta).toMatchObject({ merged: dup.id });
    expect((await c.get('admin@triconna.demo', '/data/merges')).body.data[0]).toMatchObject({ kept_name: 'Zainab Okonkwo', merged_name: 'Zainab Okonkwo' });
    expect((await c.post('admin@triconna.demo', '/data/merge/clients', { keep_id: keep.id, merge_ids: [keep.id] })).status).toBe(400);
    expect((await c.post('admin@triconna.demo', '/data/merge/clients', { keep_id: keep.id, merge_ids: ['00000000-0000-0000-0000-000000000000'] })).status).toBe(404);
    expect((await c.post('sales1@triconna.demo', '/data/merge/clients', { keep_id: keep.id, merge_ids: [dup.id] })).status).toBe(403);
    // the merged record sits in the recycle bin and can be restored
    const bin = (await c.get('admin@triconna.demo', '/data/bin')).body.data;
    expect(bin.some((b: any) => b.entity === 'client' && b.id === dup.id)).toBe(true);
  });

  it('lists, restores and permanently deletes recycle-bin records, skipping tables without soft delete', async () => {
    const bin = (await c.get('admin@triconna.demo', '/data/bin')).body.data;
    const lead = bin.find((b: any) => b.entity === 'lead' && /Test enquiry/.test(b.name));
    expect(lead).toMatchObject({ type: 'Lead' });
    expect(lead.deleted_by_name).toBeTruthy();
    expect((await c.post('sales1@triconna.demo', `/data/bin/lead/${lead.id}/restore`)).status).toBe(403);
    const restored = await c.post('admin@triconna.demo', `/data/bin/lead/${lead.id}/restore`);
    expect(restored.status).toBe(200);
    expect((await q(`SELECT deleted_at FROM leads WHERE id = $1`, [lead.id]))[0].deleted_at).toBeNull();
    expect((await c.post('admin@triconna.demo', `/data/bin/lead/${lead.id}/restore`)).status).toBe(404);   // no longer in the bin
    expect((await c.post('admin@triconna.demo', `/data/bin/invoice/${lead.id}/restore`)).status).toBe(404);   // no invoices table here
    await q(`UPDATE leads SET deleted_at = now(), deleted_by = NULL WHERE id = $1`, [lead.id]);
    expect((await c.http.delete(`/data/bin/lead/${lead.id}`).set('authorization', `Bearer ${await c.as('admin@triconna.demo')}`)).status).toBe(200);
    expect(await q(`SELECT 1 FROM leads WHERE id = $1`, [lead.id])).toHaveLength(0);
    // a client that sales still refer to cannot be purged
    const withSale = (await q(`SELECT client_id FROM sales LIMIT 1`))[0].client_id;
    await q(`UPDATE clients SET deleted_at = now() WHERE id = $1`, [withSale]);
    expect((await c.http.delete(`/data/bin/client/${withSale}`).set('authorization', `Bearer ${await c.as('admin@triconna.demo')}`)).status).toBe(409);
    expect((await c.post('admin@triconna.demo', `/data/bin/client/${withSale}/restore`)).status).toBe(200);
  });

  it('exports a company snapshot with a checksum and without secrets', async () => {
    const r = await download('admin@triconna.demo', '/data/snapshot');
    expect(r.status).toBe(200);
    expect(r.headers['content-disposition']).toMatch(/tri-op-TRC-snapshot-\d{4}-\d{2}-\d{2}\.json/);
    expect(r.headers['x-snapshot-sha256']).toMatch(/^[0-9a-f]{64}$/);
    const snap = JSON.parse(buf(r).toString());
    expect(snap.meta).toMatchObject({ format: 'tri-op-snapshot', version: 1 });
    expect(Object.keys(snap.tables)).toEqual(expect.arrayContaining(['clients', 'sales', 'journals', 'journal_lines', 'audit_log', 'users']));
    expect(snap.tables.clients.length).toBeGreaterThan(5);
    expect(JSON.stringify(snap)).not.toMatch(/password_hash|totp_secret|token_hash/);
    expect(snap.tables.users.every((u: any) => u.password_hash === undefined)).toBe(true);
    // one company only
    const companyIds = new Set(Object.values(snap.tables).flat().map((row: any) => row.company_id).filter(Boolean));
    expect(companyIds.size).toBe(1);
    expect((await c.get('admin@triconna.demo', '/data/exports')).body.data.some((e: any) => e.kind === 'snapshot' && e.sha256 === r.headers['x-snapshot-sha256'])).toBe(true);
  });
});
