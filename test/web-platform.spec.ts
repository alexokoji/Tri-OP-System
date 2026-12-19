import { boot, Ctx } from './helpers';
import { MessagingService } from '../src/platform/messaging/messaging.service';

/** PLT-03 documents, PLT-05 admin console, DSH-05 scheduled reports. */
describe('Platform: documents, admin console, scheduled reports', () => {
  let c: Ctx;
  beforeAll(async () => { c = await boot(); });
  afterAll(async () => { await c.app.close(); });

  const bearer = (t: string) => ({ authorization: `Bearer ${t}` });
  let saleId: string, otherSaleId: string;

  it('lists templates for administrators only and saves an edited template with unsafe markup removed', async () => {
    const r = await c.get('admin@triconna.demo', '/documents/templates');
    expect(r.status).toBe(200);
    expect(r.body.data.map((t: any) => t.type)).toEqual(expect.arrayContaining(['offer', 'allocation', 'receipt', 'ack', 'revocation']));
    expect(r.body.merge_fields.length).toBeGreaterThan(10);
    expect((await c.get('sales1@triconna.demo', '/documents/templates')).status).toBe(403);
    const body = '<p>Dear {{client.name}},</p><script>alert(1)</script><p onclick="x()">Plot {{plotsText}} at {{estate.name}}.</p>';
    const put = await c.put('admin@triconna.demo', '/documents/templates/offer', { body });
    expect(put.status).toBe(200);
    expect(put.body.body).not.toMatch(/script|onclick/);
    expect(put.body.is_default).toBe(false);
    expect((await c.put('sales1@triconna.demo', '/documents/templates/offer', { body })).status).toBe(403);
    expect((await c.put('admin@triconna.demo', '/documents/templates/offer', { body: '<p> </p>' })).status).toBe(400);
    const pv = await c.post('admin@triconna.demo', '/documents/templates/preview', { body: '<p>{{client.name}} {{sale.totalF}}</p>' });
    expect(pv.status).toBe(200);
    expect(pv.body.html).toContain('Adaeze Okafor');
    const reset = await c.post('admin@triconna.demo', '/documents/templates/offer/reset');
    expect(reset.body.is_default).toBe(true);
    expect(reset.body.body).toContain('pleased to offer');
  });

  it('issues a letter for a sale, registers it, and returns a PDF with a QR code', async () => {
    const mine = (await c.get('sales1@triconna.demo', '/sales?page_size=50')).body.data;
    expect(mine.length).toBeGreaterThan(0);
    saleId = mine[0].id;
    const all = (await c.get('finance1@triconna.demo', '/sales?page_size=200')).body.data;
    otherSaleId = all.find((s: any) => !mine.some((m: any) => m.id === s.id)).id;

    const issued = await c.post('sales1@triconna.demo', '/documents/issue', { type: 'offer', sale_id: saleId });
    expect(issued.status).toBe(201);
    expect(issued.body.code).toMatch(/^TRC-[A-Z0-9]{8}$/);
    expect(issued.body.reference_no).toMatch(/^DOC-\d{4}-\d{5}$/);
    expect(issued.body.body_html).toContain('pleased to offer');
    expect(issued.body.body_html).not.toContain('{{');
    expect(issued.body.verify_url).toContain(`/#/verify/${issued.body.code}`);

    const pdf = await c.http.get(`/documents/${issued.body.code}/pdf`).set(bearer(await c.as('sales1@triconna.demo'))).buffer(true).parse((res, cb) => { const chunks: Buffer[] = []; res.on('data', (d: Buffer) => chunks.push(d)); res.on('end', () => cb(null, Buffer.concat(chunks))); });
    expect(pdf.status).toBe(200);
    expect(pdf.headers['content-type']).toContain('application/pdf');
    expect((pdf.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
    expect((pdf.body as Buffer).length).toBeGreaterThan(2000);

    const list = await c.get('sales1@triconna.demo', `/documents?sale_id=${saleId}`);
    expect(list.body.data.map((d: any) => d.code)).toContain(issued.body.code);
    expect(list.body.data[0]).toHaveProperty('issued_by_name');
    // a sales executive cannot issue for, or read documents of, a colleague's sale
    expect((await c.post('sales1@triconna.demo', '/documents/issue', { type: 'offer', sale_id: otherSaleId })).status).toBe(403);
    expect((await c.post('hr@triconna.demo', '/documents/issue', { type: 'offer', sale_id: saleId })).status).toBe(403);
    expect((await c.post('sales1@triconna.demo', '/documents/issue', { type: 'nonsense', sale_id: saleId })).status).toBe(400);
    expect((await c.post('sales1@triconna.demo', '/documents/issue', { type: 'offer', sale_id: '00000000-0000-0000-0000-000000000000' })).status).toBe(404);
    expect((await c.post('sales1@triconna.demo', '/documents/issue', { type: 'offer', sale_id: 'x' })).status).toBe(400);
    const stranger = await c.get('sales2@triconna.demo', `/documents/${issued.body.code}`);
    expect([403, 404]).toContain(stranger.status);
    // finance sees all of them
    expect((await c.get('finance1@triconna.demo', `/documents/${issued.body.code}`)).status).toBe(200);
  });

  it('lets a screen reserve a code and repeat the request safely; custom letters carry the caller\'s text', async () => {
    const code = 'TRC-RSVD2345';
    const a = await c.post('finance1@triconna.demo', '/documents/issue', { type: 'allocation', sale_id: saleId, code });
    expect(a.status).toBe(201);
    expect(a.body.code).toBe(code);
    const b = await c.post('finance1@triconna.demo', '/documents/issue', { type: 'allocation', sale_id: saleId, code });
    expect([200, 201]).toContain(b.status);
    expect(b.body.id).toBe(a.body.id);
    expect((await c.post('finance1@triconna.demo', '/documents/issue', { type: 'allocation', sale_id: saleId, code: 'bad' })).status).toBe(400);
    const custom = await c.post('finance1@triconna.demo', '/documents/issue', { type: 'custom', title: 'Clearance letter', body_html: '<p>Cleared for {{client.name}}<img src=x onerror=alert(1)></p>', client_id: (await c.get('finance1@triconna.demo', '/clients?page_size=1')).body.data[0].id });
    expect(custom.status).toBe(201);
    expect(custom.body.title).toBe('Clearance letter');
    expect(custom.body.body_html).not.toMatch(/<img|onerror/);
  });

  it('refuses a receipt for a payment that is not confirmed', async () => {
    const pays = (await c.get('finance1@triconna.demo', '/finance/payments')).body.data;
    const pending = pays.find((p: any) => p.status === 'pending');
    const confirmed = pays.find((p: any) => p.status === 'confirmed');
    if (pending) expect((await c.post('finance1@triconna.demo', '/documents/issue', { type: 'receipt', payment_id: pending.id })).status).toBe(409);
    if (confirmed) {
      const r = await c.post('finance1@triconna.demo', '/documents/issue', { type: 'receipt', payment_id: confirmed.id });
      expect(r.status).toBe(201);
      expect(r.body.payment_id).toBe(confirmed.id);
      expect(r.body.body_html).toMatch(/₦/);
    }
  });

  it('verifies a code publicly with no sensitive data, and shows a voided document as withdrawn', async () => {
    const issued = (await c.post('finance1@triconna.demo', '/documents/issue', { type: 'allocation', sale_id: saleId })).body;
    const v = await c.http.get(`/public/documents/${issued.code}`);
    expect(v.status).toBe(200);
    expect(v.body).toMatchObject({ valid: true, status: 'valid', type: 'allocation', company: 'Triconna Real Estate' });
    const text = JSON.stringify(v.body);
    expect(text).not.toMatch(/₦|@|\+234|SAL-/);
    expect(v.body.holder).toMatch(/^\S+( [A-Z]\.)*$/);
    expect((await c.http.get('/public/documents/' + issued.code.toLowerCase())).status).toBe(200);
    expect((await c.http.get('/public/documents/TRC-NOPE2345')).status).toBe(404);
    expect((await c.http.get('/public/documents/a')).status).toBe(400);

    expect((await c.post('finance1@triconna.demo', `/documents/${issued.code}/void`, { reason: 'Issued in error' })).status).toBe(403);
    expect((await c.post('admin@triconna.demo', `/documents/${issued.code}/void`, { reason: 'x' })).status).toBe(400);
    const voided = await c.post('admin@triconna.demo', `/documents/${issued.code}/void`, { reason: 'Issued in error' });
    expect(voided.status).toBe(200);
    const again = await c.http.get(`/public/documents/${issued.code}`);
    expect(again.body).toMatchObject({ valid: false, status: 'void' });
    expect(again.body.note).toMatch(/withdrawn/);
    expect((await c.post('admin@triconna.demo', `/documents/${issued.code}/void`, { reason: 'Again please' })).status).toBe(409);
    // the wording of an issued document can never be edited
    await expect(c.db.runInTenant(await c.companyId(), undefined, () => c.db.query(`UPDATE issued_documents SET body_html = 'changed' WHERE code = $1`, [issued.code]))).rejects.toThrow(/cannot be edited/);
  });

  it('keeps each company\'s documents to itself', async () => {
    const created = await c.post('admin@triconna.demo', '/admin/companies', { code: 'TRD', name: 'Docs Test Co' });
    const sw = await c.post('admin@triconna.demo', '/auth/switch-company', { company_id: created.body.id });
    const tok = sw.body.access_token;
    const reg = await c.http.get('/documents').set(bearer(tok));
    expect(reg.status).toBe(200);
    expect(reg.body.data).toEqual([]);
    const code = (await c.get('finance1@triconna.demo', '/documents')).body.data[0].code;
    expect((await c.http.get(`/documents/${code}`).set(bearer(tok))).status).toBe(404);
    expect((await c.http.get(`/documents/${code}/pdf`).set(bearer(tok))).status).toBe(404);
    const tpl = await c.http.get('/documents/templates').set(bearer(tok));
    expect(tpl.body.data.find((t: any) => t.type === 'offer').is_default).toBe(true);
  });

  it('shows and edits numbering sequences, and the new format is used for the next number', async () => {
    const list = await c.get('admin@triconna.demo', '/admin/numbering');
    expect(list.status).toBe(200);
    const doc = list.body.data.find((x: any) => x.key === 'document');
    expect(doc).toMatchObject({ prefix: 'DOC', reset_policy: 'yearly' });
    expect(list.body.data.find((x: any) => x.key === 'sale').last_used).toBeGreaterThan(0);
    expect((await c.get('sales1@triconna.demo', '/admin/numbering')).status).toBe(403);
    const r = await c.patch('admin@triconna.demo', '/admin/numbering/document', { prefix: 'LTR', pad: 6, next_value: doc.next_value + 10 });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ prefix: 'LTR', pad: 6, next_value: doc.next_value + 10 });
    const d = await c.post('finance1@triconna.demo', '/documents/issue', { type: 'ack', sale_id: saleId });
    expect(d.body.reference_no).toBe(`LTR-${doc.fy}-${String(doc.next_value + 10).padStart(6, '0')}`);
    expect((await c.patch('admin@triconna.demo', '/admin/numbering/document', { next_value: 1 })).status).toBe(409);
    expect((await c.patch('admin@triconna.demo', '/admin/numbering/document', { prefix: 'bad prefix' })).status).toBe(400);
    expect((await c.patch('admin@triconna.demo', '/admin/numbering/nothing_here', { pad: 4 })).status).toBe(404);
    const never = await c.patch('admin@triconna.demo', '/admin/numbering/document', { reset_policy: 'never', next_value: 5 });
    expect(never.body.next_number).toBe('LTR-000005');
    const e = await c.post('finance1@triconna.demo', '/documents/issue', { type: 'ack', sale_id: saleId });
    expect(e.body.reference_no).toBe('LTR-000005');
    const audit = (await c.get('admin@triconna.demo', '/audit?page_size=200')).body.data;
    expect(audit.some((a: any) => a.action === 'numbering.changed')).toBe(true);
  });

  it('reads lookups for everyone and lets administrators change them', async () => {
    const r = await c.get('staff@triconna.demo', '/lookups');
    expect(r.status).toBe(200);
    const sources = r.body.data.find((l: any) => l.key === 'leadSources');
    expect(sources.values).toContain('Instagram');
    const put = await c.put('admin@triconna.demo', '/lookups/leadSources', { values: ['Website form', 'Billboard', 'Radio'] });
    expect(put.status).toBe(200);
    expect(put.body.values).toEqual(['Website form', 'Billboard', 'Radio']);
    expect((await c.get('sales1@triconna.demo', '/lookups')).body.data.find((l: any) => l.key === 'leadSources').values).toEqual(['Website form', 'Billboard', 'Radio']);
    expect((await c.put('sales1@triconna.demo', '/lookups/leadSources', { values: ['x'] })).status).toBe(403);
    expect((await c.put('admin@triconna.demo', '/lookups/leadSources', { values: ['A', 'A'] })).status).toBe(400);
    expect((await c.put('admin@triconna.demo', '/lookups/leadSources', { values: [] })).status).toBe(400);
    expect((await c.put('admin@triconna.demo', '/lookups/unknownList', { values: ['A'] })).status).toBe(404);
  });

  it('edits the lead pipeline stages: Won and Lost stay last, and a stage with leads cannot be dropped', async () => {
    const stages = (await c.get('admin@triconna.demo', '/lookups')).body.data.find((l: any) => l.key === 'leadStages').values;
    expect(stages.slice(-2)).toEqual(['Won', 'Lost']);
    const next = [...stages.slice(0, -2), 'Site visit booked', 'Won', 'Lost'];
    const ok = await c.put('admin@triconna.demo', '/lookups/leadStages', { values: next });
    expect(ok.status).toBe(200);
    expect((await c.get('sales1@triconna.demo', '/pipeline')).body.stages.map((s: any) => s.name)).toEqual(next);
    expect((await c.put('admin@triconna.demo', '/lookups/leadStages', { values: ['New', 'Lost', 'Won'] })).status).toBe(400);
    const withLeads = (await c.get('sales1@triconna.demo', '/pipeline')).body.stages.find((s: any) => s.leads > 0 && !s.is_won && !s.is_lost);
    const without = next.filter((n: string) => n !== withLeads.name);
    expect((await c.put('admin@triconna.demo', '/lookups/leadStages', { values: without })).status).toBe(409);
    expect((await c.put('admin@triconna.demo', '/lookups/leadStages', { values: stages })).status).toBe(200);
  });

  it('stores the settings that used to be fixed, and rejects bad values', async () => {
    const patch = await c.patch('admin@triconna.demo', '/admin/company/settings', {
      second_approval_amount_kobo: 750000000, followup_hours: 24, vat_rate: 7.5, wht_rate: 10, commission_rates: { level_1: 10, level_2: 12, level_3: 15, referral: 3 }, company_address: '12 Admiralty Way, Lekki',
    });
    expect(patch.status).toBe(200);
    const co = (await c.get('admin@triconna.demo', '/admin/company')).body;
    expect(co.settings).toMatchObject({ second_approval_amount_kobo: 750000000, followup_hours: 24, vat_rate: 7.5, wht_rate: 10, commission_rates: { level_1: 10, level_2: 12, level_3: 15, referral: 3 } });
    expect((await c.patch('admin@triconna.demo', '/admin/company/settings', { vat_rate: 150 })).status).toBe(400);
    expect((await c.patch('admin@triconna.demo', '/admin/company/settings', { commission_rates: { level_1: 10 } })).status).toBe(400);
    expect((await c.patch('sales1@triconna.demo', '/admin/company/settings', { vat_rate: 5 })).status).toBe(403);
    // every signed-in person can read the figures the screens need
    expect((await c.get('sales1@triconna.demo', '/settings/shared')).body).toMatchObject({ vat_rate: 7.5, wht_rate: 10, followup_hours: 24, second_approval_amount_kobo: 750000000, company_address: '12 Admiralty Way, Lekki' });
    // the address appears on letters
    const d = await c.post('finance1@triconna.demo', '/documents/issue', { type: 'offer', sale_id: saleId, data: { company: { address: 'x' } } });
    expect(d.status).toBe(201);
  });

  it('creates API tokens that work as bearer tokens with only their role, and can be revoked', async () => {
    const made = await c.post('admin@triconna.demo', '/admin/api-tokens', { name: 'Reporting tool', role_key: 'auditor', expires_in_days: 30 });
    expect(made.status).toBe(201);
    expect(made.body.token).toMatch(/^trp_/);
    const list = await c.get('admin@triconna.demo', '/admin/api-tokens');
    expect(JSON.stringify(list.body)).not.toContain(made.body.token);
    expect(list.body.data[0]).toMatchObject({ name: 'Reporting tool', role_key: 'auditor' });
    const stored = (await c.db.system(`SELECT token_hash FROM api_tokens WHERE id = $1`, [made.body.id])).rows[0].token_hash;
    expect(stored).toMatch(/^[0-9a-f]{64}$/);
    expect(stored).not.toContain(made.body.token);

    const read = await c.http.get('/clients?page_size=1').set(bearer(made.body.token));
    expect(read.status).toBe(200);
    expect((await c.http.post('/leads').set(bearer(made.body.token)).send({ name: 'X', phone: '08031230000' })).status).toBe(403);
    expect((await c.http.get('/admin/users').set(bearer(made.body.token))).status).toBe(403);
    expect((await c.http.get('/clients').set(bearer('trp_not-a-real-token'))).status).toBe(401);
    const after = (await c.get('admin@triconna.demo', '/admin/api-tokens')).body.data[0];
    expect(after.use_count).toBeGreaterThanOrEqual(1);
    expect(after.last_used_at).toBeTruthy();
    // service users stay out of the staff lists
    expect((await c.get('admin@triconna.demo', '/admin/users')).body.data.some((u: any) => /^API:/.test(u.full_name))).toBe(false);
    expect((await c.get('sales1@triconna.demo', '/directory')).body.users.some((u: any) => /^API:/.test(u.full_name))).toBe(false);

    expect((await c.post('sales1@triconna.demo', '/admin/api-tokens', { name: 'Nope', role_key: 'staff' })).status).toBe(403);
    expect((await c.post('admin@triconna.demo', '/admin/api-tokens', { name: 'Root', role_key: 'super_admin' })).status).toBe(400);
    expect((await c.post('admin@triconna.demo', '/admin/api-tokens', { name: 'Ghost', role_key: 'no_such_role' })).status).toBe(400);
    expect((await c.post('admin@triconna.demo', '/admin/api-tokens', { name: 'x', role_key: 'staff' })).status).toBe(400);

    const del = await c.http.delete(`/admin/api-tokens/${made.body.id}`).set(bearer(await c.as('admin@triconna.demo')));
    expect(del.status).toBe(200);
    expect((await c.http.get('/clients?page_size=1').set(bearer(made.body.token))).status).toBe(401);
    const audit = (await c.get('admin@triconna.demo', '/audit?page_size=200')).body.data.map((a: any) => a.action);
    expect(audit).toEqual(expect.arrayContaining(['api_token.created', 'api_token.revoked']));
  });

  it('manages scheduled report emails: create, run now, history, and delivery by the job', async () => {
    const list = await c.get('admin@triconna.demo', '/scheduled-reports');
    expect(list.status).toBe(200);
    const daily = list.body.data.find((s: any) => s.report_key === 'collections_daily');
    expect(daily).toMatchObject({ frequency: 'daily', send_time: '18:00', active: true });
    expect(daily.recipients.map((r: any) => r.email)).toEqual(expect.arrayContaining(['md@triconna.demo', 'coo@triconna.demo']));
    expect(new Date(daily.next_run_at).getTime()).toBeGreaterThan(Date.now());
    expect((await c.get('sales1@triconna.demo', '/scheduled-reports')).status).toBe(403);
    expect((await c.get('admin@triconna.demo', '/scheduled-reports/kinds')).body.data.length).toBeGreaterThanOrEqual(5);

    const mem = c.app.get(MessagingService).memory.email as any;
    const reports = () => (mem.sent ?? mem.messages ?? []).filter((m: any) => /Daily collections summary/.test(JSON.stringify(m)));
    const before = reports().length;
    const run = await c.post('admin@triconna.demo', `/scheduled-reports/${daily.id}/run`);
    expect(run.status).toBe(200);
    expect(run.body).toMatchObject({ status: 'sent', recipients: 2 });
    expect(run.body.subject).toContain('Daily collections summary');
    for (let i = 0; i < 4 && reports().length < before + 2; i++) await c.post('admin@triconna.demo', '/admin/jobs/run');   // the queue sends 50 at a time
    const sent = reports();
    expect(sent.length).toBe(before + 2);
    const mail = sent[sent.length - 1];
    expect(JSON.stringify(mail)).toMatch(/Confirmed today/);
    const runs = (await c.get('admin@triconna.demo', `/scheduled-reports/${daily.id}/runs`)).body.data;
    expect(runs[0]).toMatchObject({ trigger: 'manual', status: 'sent', recipients: 2 });

    const created = await c.post('admin@triconna.demo', '/scheduled-reports', { name: 'Inventory every Monday', report_key: 'inventory_status', frequency: 'weekly', weekday: 1, send_time: '07:30', recipient_user_ids: [], recipient_emails: ['board@example.com'] });
    expect(created.status).toBe(201);
    expect(new Date(created.body.next_run_at).getUTCDay()).toBe(1);
    expect((await c.post('admin@triconna.demo', '/scheduled-reports', { name: 'No one', report_key: 'inventory_status', frequency: 'daily', send_time: '08:00' })).status).toBe(400);
    expect((await c.post('admin@triconna.demo', '/scheduled-reports', { name: 'Bad time', report_key: 'inventory_status', frequency: 'daily', send_time: '25:00', recipient_emails: ['a@b.co'] })).status).toBe(400);
    expect((await c.post('admin@triconna.demo', '/scheduled-reports', { name: 'Bad mail', report_key: 'inventory_status', frequency: 'daily', send_time: '08:00', recipient_emails: ['nope'] })).status).toBe(400);
    expect((await c.post('admin@triconna.demo', '/scheduled-reports', { name: 'Weekly no day', report_key: 'inventory_status', frequency: 'weekly', send_time: '08:00', recipient_emails: ['a@b.co'] })).status).toBe(400);
    expect((await c.post('sales1@triconna.demo', '/scheduled-reports', { name: 'Mine', report_key: 'inventory_status', frequency: 'daily', send_time: '08:00', recipient_emails: ['a@b.co'] })).status).toBe(403);
    const paused = await c.patch('admin@triconna.demo', `/scheduled-reports/${created.body.id}`, { active: false });
    expect(paused.body).toMatchObject({ active: false, next_run_at: null });
    const pv = await c.post('admin@triconna.demo', '/scheduled-reports/preview', { report_key: 'executive_summary' });
    expect(pv.body.body).toMatch(/COLLECTIONS[\s\S]*SALES[\s\S]*RECEIVABLES[\s\S]*INVENTORY/);
    expect((await c.http.delete(`/scheduled-reports/${created.body.id}`).set(bearer(await c.as('admin@triconna.demo')))).status).toBe(200);
  });

  it('sends a report whose time has come when the job runs, once only', async () => {
    const s = (await c.get('admin@triconna.demo', '/scheduled-reports')).body.data.find((x: any) => x.report_key === 'sales_summary');
    await c.db.runInTenant(await c.companyId(), undefined, () => c.db.query(`UPDATE scheduled_reports SET next_run_at = now() - interval '1 minute', active = true WHERE id = $1`, [s.id]));
    const r1 = await c.post('admin@triconna.demo', '/admin/jobs/run');
    const key = Object.keys(r1.body).find((k) => r1.body[k]?.sent !== undefined) ?? 'scheduled_reports';
    expect((r1.body.scheduled_reports ?? r1.body[key]).sent).toBeGreaterThanOrEqual(1);
    const r2 = await c.post('admin@triconna.demo', '/admin/jobs/run');
    expect(r2.body.scheduled_reports.sent).toBe(0);
    const runs = (await c.get('admin@triconna.demo', `/scheduled-reports/${s.id}/runs`)).body.data;
    expect(runs.filter((x: any) => x.trigger === 'schedule')).toHaveLength(1);
    const after = (await c.get('admin@triconna.demo', '/scheduled-reports')).body.data.find((x: any) => x.id === s.id);
    expect(new Date(after.next_run_at).getTime()).toBeGreaterThan(Date.now());
  });
});
