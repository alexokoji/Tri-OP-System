import { boot, Ctx } from './helpers';

const COO = 'coo@triconna.demo', CX = 'cx@triconna.demo', CXLEAD = 'cxlead@triconna.demo', SALES = 'sales1@triconna.demo', STAFF = 'staff@triconna.demo', AUDITOR = 'auditor@triconna.demo';
const future = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
const past = () => new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10);

describe('Appointments', () => {
  let c: Ctx; let cooId: string, staffId: string, clientId: string, clientName: string; let appt: any;
  beforeAll(async () => {
    c = await boot();
    cooId = (await c.get(COO, '/me')).body.id; staffId = (await c.get(STAFF, '/me')).body.id;
    const client = (await c.get(CX, '/clients')).body.data[0]; clientId = client.id; clientName = client.name;
    await c.db.system(`UPDATE clients SET phone_norm = '+2348031112222', email = 'appt.client@mail.example' WHERE id = $1`, [clientId]);
  });
  afterAll(async () => { await c.app.close(); });
  const book = (email: string, body: object) => c.post(email, '/appointments', body);
  const outbound = async (id: string) => (await c.db.system(`SELECT channel FROM outbound_messages WHERE related_type = 'appointment' AND related_id = $1`, [id])).rows.map((r: any) => r.channel).sort();
  const notes = async (userId: string, type: string) => (await c.db.system(`SELECT title FROM notifications WHERE user_id = $1 AND type = $2 ORDER BY created_at DESC`, [userId, type])).rows;

  it('books a client in to see an executive: the executive is told, the client gets the details', async () => {
    const r = await book(CX, { client_id: clientId, host_id: cooId, date: future(3), time: '10:00', duration_minutes: 45, purpose: 'Discuss allocation of Plot B12', mode: 'in_person', location: 'Head office, 3rd floor' });
    expect(r.status).toBe(201);
    appt = r.body;
    expect(appt).toMatchObject({ ref: expect.stringMatching(/^APT-/), host_id: cooId, status: 'scheduled', who_name: clientName, who_kind: 'client', start_time: '10:00', duration_minutes: 45 });
    // the executive is told in the app (and, being a critical notice, by email)
    const n = await notes(cooId, 'appointment.booked');
    expect(n).toHaveLength(1); expect(n[0].title).toContain(clientName);
    const mail = (await c.db.system(`SELECT channel FROM outbound_messages WHERE related_type = 'notification' AND user_id = $1`, [cooId])).rows.map((x: any) => x.channel);
    expect(mail).toContain('email');
    // the client is sent the details by text and email
    expect(await outbound(appt.id)).toEqual(['email', 'sms']);
    // and it is logged on the client's record
    const log = (await c.db.system(`SELECT summary FROM interactions WHERE client_id = $1 AND type = 'appointment'`, [clientId])).rows;
    expect(log).toHaveLength(1);
  });

  it('will not double-book a person, set one in the past, or book someone with no way to reach them', async () => {
    const clash = await book(CX, { client_id: clientId, host_id: cooId, date: future(3), time: '10:30', duration_minutes: 30 });
    expect(clash.status).toBe(409); expect(JSON.stringify(clash.body)).toContain('10:00 to 10:45');
    expect((await book(CX, { client_id: clientId, host_id: cooId, date: future(3), time: '10:45' })).status).toBe(201);   // right after is fine
    expect((await book(CX, { client_id: clientId, host_id: cooId, date: past(), time: '10:00' })).status).toBe(400);
    expect((await book(CX, { visitor_name: 'Walk-in Person', host_id: cooId, date: future(5), time: '09:00' })).status).toBe(400);
    expect((await book(CX, { host_id: cooId, date: future(5), time: '09:00' })).status).toBe(400);
    expect((await book(CX, { client_id: clientId, host_id: cooId, date: future(5), time: '09:00', mode: 'virtual', meeting_link: 'not-a-link' })).status).toBe(400);
    const busy = (await c.get(CX, `/appointments/availability?host_id=${cooId}&date=${future(3)}`)).body.data;
    expect(busy.map((b: any) => [b.start, b.end])).toEqual([['10:00', '10:45'], ['10:45', '11:15']]);
  });

  it('books someone who is not a client yet, with their own contact details', async () => {
    const r = await book(SALES, { visitor_name: 'Ngozi Newcomer', visitor_phone: '08055550000', visitor_email: 'ngozi@mail.example', host_id: cooId, date: future(4), time: '14:00', purpose: 'Wants to invest', mode: 'virtual', meeting_link: 'https://meet.example.com/abc' });
    expect(r.status).toBe(201); expect(r.body).toMatchObject({ who_name: 'Ngozi Newcomer', who_kind: 'visitor' });
    expect(await outbound(r.body.id)).toEqual(['email', 'sms']);
  });

  it('shows people their own appointments, and everyone\'s to those who manage them', async () => {
    // the executive sees theirs; the staff member sees none; customer experience (company scope) sees all; the booker sees what they booked
    expect((await c.get(COO, '/appointments')).body.data.length).toBeGreaterThanOrEqual(3);
    expect((await c.get(STAFF, '/appointments')).body.data).toHaveLength(0);
    expect((await c.get(CXLEAD, '/appointments')).body.data.length).toBeGreaterThanOrEqual(3);
    expect((await c.get(SALES, '/appointments')).body.data).toHaveLength(1);
    expect((await c.get(STAFF, `/appointments/${appt.id}`)).status).toBe(404);
    expect((await c.get(AUDITOR, '/appointments')).status).toBe(200);
    expect((await c.post(AUDITOR, '/appointments', { client_id: clientId, host_id: cooId, date: future(6), time: '09:00' })).status).toBe(403);
  });

  it('lets the host confirm, move and cancel; others cannot', async () => {
    expect((await c.post(STAFF, `/appointments/${appt.id}/confirm`)).status).toBe(404);
    const ok = await c.post(COO, `/appointments/${appt.id}/confirm`);
    expect(ok.status).toBe(200); expect(ok.body.status).toBe('confirmed');
    expect((await notes((await c.get(CX, '/me')).body.id, 'appointment.confirmed'))).toHaveLength(1);   // whoever booked it hears back
    const before = (await outbound(appt.id)).length;
    const moved = await c.patch(CX, `/appointments/${appt.id}`, { date: future(7), time: '15:00' });
    expect(moved.status).toBe(200); expect(moved.body).toMatchObject({ scheduled_date: future(7), start_time: '15:00', status: 'scheduled' });
    expect((await outbound(appt.id)).length).toBe(before + 2);                           // the client is told of the new time
    expect((await notes(cooId, 'appointment.rescheduled'))).toHaveLength(1);
    expect((await c.patch(CX, `/appointments/${appt.id}`, { date: past(), time: '10:00' })).status).toBe(400);
    expect((await c.post(CX, `/appointments/${appt.id}/cancel`, { reason: '' })).status).toBe(400);
    const gone = await c.post(CX, `/appointments/${appt.id}/cancel`, { reason: 'Executive travelling' });
    expect(gone.body).toMatchObject({ status: 'cancelled', cancel_reason: 'Executive travelling' });
    expect((await c.post(CX, `/appointments/${appt.id}/cancel`, { reason: 'again please' })).status).toBe(409);
    expect((await notes(cooId, 'appointment.cancelled')).length).toBeGreaterThanOrEqual(1);
    // a cancelled time is free again
    expect((await c.get(CX, `/appointments/availability?host_id=${cooId}&date=${future(7)}`)).body.data).toHaveLength(0);
  });

  it('records what happened, including a no-show, and logs it on the client', async () => {
    const a = (await book(CX, { client_id: clientId, host_id: cooId, date: future(8), time: '09:00', purpose: 'Payment plan' })).body;
    const done = await c.post(COO, `/appointments/${a.id}/complete`, { outcome: 'Agreed a 6 month plan' });
    expect(done.body).toMatchObject({ status: 'completed', outcome: 'Agreed a 6 month plan' });
    const b = (await book(CX, { client_id: clientId, host_id: cooId, date: future(8), time: '11:00' })).body;
    expect((await c.post(COO, `/appointments/${b.id}/complete`, { outcome: 'Did not come', no_show: true })).body.status).toBe('no_show');
    expect((await c.post(COO, `/appointments/${b.id}/complete`, { outcome: 'twice over' })).status).toBe(409);
    const log = (await c.db.system(`SELECT summary FROM interactions WHERE client_id = $1 AND type = 'appointment'`, [clientId])).rows.map((r: any) => r.summary);
    expect(log.some((s: string) => s.startsWith('Appointment held'))).toBe(true); expect(log.some((s: string) => s.startsWith('Appointment missed'))).toBe(true);
  });

  it('gives a calendar file and a private calendar feed the host can subscribe to', async () => {
    const a = (await book(CX, { client_id: clientId, host_id: cooId, date: future(9), time: '13:00', duration_minutes: 60, purpose: 'Site plan review', location: 'Boardroom' })).body;
    const f = await c.get(COO, `/appointments/${a.id}/ics`);
    expect(f.status).toBe(200); expect(f.headers['content-type']).toContain('text/calendar'); expect(f.headers['content-disposition']).toContain(`${a.ref}.ics`);
    expect(f.text).toContain('BEGIN:VEVENT'); expect(f.text).toContain(`DTSTART:${future(9).replace(/-/g, '')}T120000Z`); expect(f.text).toContain(`DTEND:${future(9).replace(/-/g, '')}T130000Z`); expect(f.text).toContain('LOCATION:Boardroom');
    const link = (await c.get(COO, '/appointments/feed-link')).body.path as string;
    const feed = await c.http.get(link);                                                  // no sign-in: calendar apps cannot send one
    expect(feed.status).toBe(200); expect(feed.text).toContain('BEGIN:VCALENDAR'); expect(feed.text).toContain(`UID:${a.id}@tri-op`);
    expect(feed.text).not.toContain(`UID:${appt.id}@tri-op`);                            // cancelled ones are left out
    expect((await c.http.get(link.replace(/.\.ics$/, (m) => (m[0] === 'a' ? 'b' : 'a') + '.ics'))).status).toBe(404);   // a tampered address is refused
    const other = (await c.get(STAFF, '/appointments/feed-link')).body.path as string;
    expect((await c.http.get(other)).text).not.toContain(`UID:${a.id}@tri-op`);          // someone else's calendar does not hold it
  });

  it('reminds the host and the visitor the day before, and asks the host to record the outcome afterwards', async () => {
    const soon = new Date(Date.now() + 5 * 3_600_000 + 3_600_000);       // about six hours away, in Lagos time
    const lagos = new Date(soon.getTime() + 3_600_000).toISOString();
    const a = (await book(CX, { client_id: clientId, host_id: staffId, date: lagos.slice(0, 10), time: lagos.slice(11, 16), purpose: 'Document pick-up' })).body;
    // run it through the tenant context the way the background job does
    const co = (await c.db.system(`SELECT id FROM companies LIMIT 1`)).rows[0];
    const svc = c.app.get(require('../src/modules/workspace/appointments.service').AppointmentsService);
    const before = (await outbound(a.id)).length;
    const r: any = await c.db.runInTenant(co.id, undefined, () => svc.runReminders());
    expect(r.reminded).toBeGreaterThanOrEqual(1);
    expect((await notes(staffId, 'appointment.reminder'))).toHaveLength(1);
    expect((await outbound(a.id)).length).toBe(before + 2);
    expect(((await c.db.runInTenant(co.id, undefined, () => svc.runReminders())) as any).reminded).toBe(0);   // each is sent once
    // long after it was due, the host is asked what happened
    const later: any = await c.db.runInTenant(co.id, undefined, () => svc.runReminders(Date.now() + 12 * 3_600_000));
    expect(later.chased).toBeGreaterThanOrEqual(1);
    expect((await notes(staffId, 'appointment.overdue'))).toHaveLength(1);
  });
});
