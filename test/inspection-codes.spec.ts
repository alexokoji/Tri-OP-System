import { boot, Ctx } from './helpers';

const ADMIN = 'admin@triconna.demo', SM = 'sales.manager@triconna.demo', PM = 'property@triconna.demo';
const iso = (d: Date) => d.toISOString().slice(0, 10);
const future = (n: number) => iso(new Date(Date.now() + n * 86_400_000));

describe('Inspection codes', () => {
  let c: Ctx; let key: string, writeKey: string; let estate: any, plot: any;
  beforeAll(async () => {
    c = await boot();
    key = (await c.post(ADMIN, '/integrations/api-keys', { name: 'Tri-Pay', scopes: ['inspections:read', 'inventory:read'] })).body.key;
    writeKey = (await c.post(ADMIN, '/integrations/api-keys', { name: 'Site only', scopes: ['inventory:read'] })).body.key;
    estate = (await c.get(PM, '/estates')).body.data[0];
    plot = (await c.get(PM, `/plots?estate_id=${estate.id}&status=available`)).body.data[0];
  });
  afterAll(async () => { await c.app.close(); });
  const lookup = (code: string, k = key) => c.http.get(`/api/v1/inspection-codes/${code}`).set('authorization', `Bearer ${k}`);
  const messages = async (id: string) => (await c.db.system(`SELECT channel, to_address, subject, body FROM outbound_messages WHERE related_type = 'inspection_code' AND related_id = $1 ORDER BY channel`, [id])).rows as any[];

  it('lets staff check a code the way the website and Tri-Pay see it', async () => {
    const lead = (await c.post(SM, '/leads', { name: 'Check Person', phone: '08031230199', email: 'check.person@mail.example' })).body;
    const ins = (await c.post(SM, '/inspections', { lead_id: lead.id, estate_id: estate.id, date: future(4), time: '09:00' })).body;
    expect(ins.code_sent_at).toBeTruthy();                       // the booking answer carries the code and when it was sent
    const r = await c.get(SM, `/inspections/check-code/${ins.inspection_code.toLowerCase()}`);
    expect(r.status).toBe(200);
    expect(r.body.data).toMatchObject({ code: ins.inspection_code, can_proceed_to_payment: false, person: { name: 'Check Person' } });
    expect((await c.get(SM, '/inspections/check-code/INS-NOPE-NOPE')).status).toBe(404);
  });

  it('gives every inspection its own code and sends it by SMS and email', async () => {
    const lead = (await c.post(SM, '/leads', { name: 'Code Person', phone: '08031230100', email: 'code.person@mail.example', location: 'Lekki' })).body;
    const a = (await c.post(SM, '/inspections', { lead_id: lead.id, estate_id: estate.id, plot_id: plot.id, date: future(3), time: '10:00' })).body;
    const b = (await c.post(SM, '/inspections', { lead_id: lead.id, estate_id: estate.id, date: future(5), time: '11:00' })).body;
    expect(a.inspection_code).toMatch(/^INS-[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}$/);
    expect(b.inspection_code).toMatch(/^INS-/); expect(b.inspection_code).not.toBe(a.inspection_code);
    const m = await messages(a.id);
    expect(m.map((x) => x.channel)).toEqual(['email', 'sms']);
    expect(m.find((x) => x.channel === 'sms')).toMatchObject({ to_address: '+2348031230100' });
    expect(m.find((x) => x.channel === 'sms').body).toContain(a.inspection_code);
    expect(m.find((x) => x.channel === 'email')).toMatchObject({ to_address: 'code.person@mail.example', subject: expect.stringContaining(a.inspection_code) });
    // staff can send it again
    expect((await c.post(SM, `/inspections/${a.id}/resend-code`)).body).toMatchObject({ sms: true, email: true });
    expect(await messages(a.id)).toHaveLength(4);
  });

  it('opens with the code: who, what they inspected and chose, history, and whether they may pay', async () => {
    const lead = (await c.post(SM, '/leads', { name: 'Lookup Person', phone: '08031230101', email: 'lookup@mail.example', location: 'Ikeja', ready_for_inspection: true })).body;
    const ins = (await c.post(SM, '/inspections', { lead_id: lead.id, estate_id: estate.id, plot_id: plot.id, date: future(2), time: '09:30' })).body;
    const r = await lookup(ins.inspection_code.toLowerCase());                                   // the code is not case-sensitive
    expect(r.status).toBe(200);
    const d = r.body.data;
    expect(d).toMatchObject({ code: ins.inspection_code, inspected: false, can_proceed_to_payment: false });
    expect(d.inspection).toMatchObject({ status: 'scheduled', mode: 'physical', scheduled_date: future(2) });
    expect(d.person).toMatchObject({ type: 'lead', name: 'Lookup Person', phone: '08031230101', email: 'lookup@mail.example', location: 'Ikeja' });
    expect(d.estate).toMatchObject({ id: estate.id, name: estate.name }); expect(Array.isArray(d.estate.prices)).toBe(true); expect(Array.isArray(d.estate.plans)).toBe(true);
    expect(d.chosen_plots.map((p: any) => p.id)).toEqual([plot.id]); expect(d.chosen_plots[0]).toMatchObject({ status: 'available', size_class: expect.any(String) });
    expect(d.registration).toMatchObject({ client_registered: false });
    // after the officer records the visit, the person may pay
    expect((await c.post(SM, `/inspections/${ins.id}/outcome`, { outcome: 'Liked plot', result: 'interested' })).status).toBeLessThan(300);
    const after = (await lookup(ins.inspection_code)).body.data;
    expect(after).toMatchObject({ inspected: true, can_proceed_to_payment: true }); expect(after.inspection).toMatchObject({ status: 'completed', result: 'interested' });
  });

  it('holds a client\'s whole record and history, with identification masked', async () => {
    const client = (await c.post(SM, '/clients', { name: 'Full Client', phone: '08031230102', email: 'full@mail.example', address: '5 Ring Road', profile: { gender: 'female', date_of_birth: '1990-02-03', occupation: 'Engineer', nin: '12345678901', next_of_kin: { name: 'Next Kin', relationship: 'Sister', phone: '08030000000' } } })).body;
    const ins = (await c.post(SM, '/inspections', { client_id: client.id, estate_id: estate.id, date: future(4), time: '14:00' })).body;
    const d = (await lookup(ins.inspection_code)).body.data;
    expect(d.person).toMatchObject({ type: 'client', id: client.id, name: 'Full Client', address: '5 Ring Road' });
    expect(d.person.profile).toMatchObject({ gender: 'female', date_of_birth: '1990-02-03', occupation: 'Engineer', nin_masked: '*******8901', next_of_kin: { name: 'Next Kin' } });
    expect(JSON.stringify(d)).not.toContain('12345678901');
    expect(d.registration).toMatchObject({ client_registered: true, identification: true, next_of_kin: true, passport_photo: false });
    const second = (await c.post(SM, '/inspections', { client_id: client.id, estate_id: estate.id, date: future(6), time: '14:00' })).body;
    const h = (await lookup(second.inspection_code)).body.data.history;
    expect(h.inspections.map((x: any) => x.code)).toEqual([ins.inspection_code]);
    expect(Array.isArray(h.purchases)).toBe(true);
    // a client with a purchase shows it
    const sale = (await c.get(SM, '/sales')).body.data[0];
    const buyer = sale.client_id;
    const ins3 = (await c.post(SM, '/inspections', { client_id: buyer, estate_id: estate.id, date: future(7), time: '10:30' }).then((r) => r)).body;
    if (ins3.inspection_code) expect((await lookup(ins3.inspection_code)).body.data.history.purchases.length).toBeGreaterThan(0);
  });

  it('refuses wrong codes, missing permission, and guessing', async () => {
    expect((await lookup('INS-AAAA-BBBB')).status).toBe(404);
    expect((await lookup('not-a-code')).status).toBe(404);
    const lead = (await c.post(SM, '/leads', { name: 'Scope Person', phone: '08031230103' })).body;
    const ins = (await c.post(SM, '/inspections', { lead_id: lead.id, estate_id: estate.id, date: future(2), time: '16:00' })).body;
    expect((await lookup(ins.inspection_code, writeKey)).status).toBe(403);
    expect((await c.http.get(`/api/v1/inspection-codes/${ins.inspection_code}`)).status).toBe(401);
    const guesser = (await c.post(ADMIN, '/integrations/api-keys', { name: 'Guesser', scopes: ['inspections:read'] })).body.key;
    const codes: number[] = []; for (let i = 0; i < 12; i++) codes.push((await lookup(`INS-ZZZZ-${String(1000 + i).replace(/0/g, 'A').replace(/1/g, 'B')}`, guesser)).status);
    expect(codes.slice(0, 10).every((x) => x === 404)).toBe(true); expect(codes[10]).toBe(429);
    expect((await lookup(ins.inspection_code, guesser)).status).toBe(429);                       // even a right code waits once guessing starts
    expect((await lookup(ins.inspection_code)).status).toBe(200);                                // other keys are not affected
  });

  it('lists inspections for the integration', async () => {
    const r = await c.http.get('/api/v1/inspections?status=scheduled').set('authorization', `Bearer ${key}`);
    expect(r.status).toBe(200); expect(r.body.data[0]).toMatchObject({ code: expect.stringMatching(/^INS-/), status: 'scheduled', estate_name: expect.any(String) });
  });
});
