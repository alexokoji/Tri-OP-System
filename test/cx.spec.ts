import { JobsService } from '../src/platform/jobs/jobs.service';
import { boot, Ctx, freshPlot } from './helpers';

const CX = 'cx@triconna.demo', LEAD = 'cxlead@triconna.demo', COO = 'coo@triconna.demo', SALES = 'sales1@triconna.demo', ADMIN = 'admin@triconna.demo';
const SECRET = 'dev-inbound-email-secret';
let seq = 0;
const phone = () => `0906${String(2000000 + ++seq * 13)}`;

describe('Customer experience: tickets and SLA', () => {
  let c: Ctx;
  const tick = () => c.app.get(JobsService).tick();
  const raw = async <T = any>(sql: string, p: any[] = []) => (await c.db.system(sql, p)).rows as T[];
  const mkTicket = async (extra: object = {}, who = CX) => (await c.post(who, '/cx/tickets', { channel: 'phone', subject: `Ticket ${++seq} about a thing`, ...extra })).body;
  const names = async (who: string, type: string) => (await c.get(who, '/notifications')).body.data.filter((n: any) => n.type === type);
  let sale: { id: string; sale_no: string; client_id: string; plot_id: string; price_kobo: number };

  async function newSale(plotIdx: number) {
    const lead = (await c.post(SALES, '/leads', { name: `Buyer ${++seq}`, phone: phone(), email: `buyer${seq}@example.invalid` })).body;
    const plot = await freshPlot(c, plotIdx);
    const conv = (await c.post(SALES, `/leads/${lead.id}/convert`, { plot_id: plot.id })).body;
    return { ...conv.sale, client_id: conv.client.id, plot_id: plot.id, plot_number: plot.plot_number } as typeof sale & { plot_number: string };
  }

  beforeAll(async () => { c = await boot(); sale = await newSale(40); });
  afterAll(async () => { await c.app.close(); });

  describe('Raising tickets (CX-01, CX-03)', () => {
    it('applies the category defaults, routes to the right team and sets SLA targets', async () => {
      const pay = await mkTicket({ category: 'payment', description: 'Where is my receipt?' });
      expect(pay.ticket_no).toMatch(/^TKT-20\d\d-\d{5}$/);
      expect(pay.priority).toBe('high');
      const d = (await c.get(CX, `/cx/tickets/${pay.id}`)).body;
      expect(['Funke Finance', 'Femi Finance (second officer)']).toContain(d.owner.full_name);
      expect(new Date(d.first_response_due_at).getTime()).toBeGreaterThan(new Date(d.created_at).getTime());
      expect(new Date(d.resolution_due_at).getTime()).toBeGreaterThan(new Date(d.first_response_due_at).getTime());
      expect(d.sla.policy).toMatchObject({ first_response_minutes: 60, business_hours: true });
      expect(d.messages[0]).toMatchObject({ direction: 'inbound', body: 'Where is my receipt?' });
      const alloc = await mkTicket({ category: 'allocation' });
      expect((await c.get(CX, `/cx/tickets/${alloc.id}`)).body.owner.full_name).toBe('Chioma Customer Experience');
      expect((await c.get('finance1@triconna.demo', '/notifications')).body.data.concat((await c.get('finance2@triconna.demo', '/notifications')).body.data).some((n: any) => n.type === 'ticket.assigned' && n.link.ticket_id === pay.id)).toBe(true);
    });

    it('links the ticket to the client 360 and the plot (from the sale, or by matching phone or email)', async () => {
      const bySale = await mkTicket({ sale_id: sale.id, subject: 'Question about my plot' });
      expect(bySale).toMatchObject({ client_id: sale.client_id, plot_id: sale.plot_id, sale_id: sale.id });
      const client = (await c.get(CX, `/clients/${sale.client_id}`)).body;
      expect(client.tickets.map((t: any) => t.id)).toContain(bySale.id);
      const plot = (await c.get('property@triconna.demo', `/plots/${sale.plot_id}`)).body;
      expect(plot.tickets.map((t: any) => t.id)).toContain(bySale.id);

      const row = (await raw(`SELECT phone_norm, email FROM clients WHERE id = $1`, [sale.client_id]))[0];
      const byPhone = await mkTicket({ requester_phone: row.phone_norm.replace('+234', '0') });
      expect(byPhone.client_id).toBe(sale.client_id);
      const byEmail = await mkTicket({ channel: 'email', requester_email: row.email.toUpperCase() });
      expect(byEmail.client_id).toBe(sale.client_id);
      const stranger = await mkTicket({ requester_name: 'Not a client', requester_phone: '08011119999' });
      expect(stranger.client_id).toBeNull();
      expect(stranger.requester_name).toBe('Not a client');
    });

    it('does not guess when a client has several purchases, and rejects inconsistent links', async () => {
      const other = await newSale(41);
      // Give the first client a second purchase
      const lead = (await c.post(SALES, '/leads', { name: 'Repeat Buyer', phone: (await raw(`SELECT phone FROM clients WHERE id = $1`, [sale.client_id]))[0].phone })).body;
      const plot2 = await freshPlot(c, 42);
      await c.post(SALES, `/leads/${lead.id}/convert`, { plot_id: plot2.id });
      const ambiguous = await mkTicket({ client_id: sale.client_id });
      expect(ambiguous.sale_id).toBeNull();
      const picked = await mkTicket({ client_id: sale.client_id, plot_id: plot2.id });
      expect(picked.plot_id).toBe(plot2.id);
      expect(picked.sale_id).not.toBeNull();
      expect((await c.post(CX, '/cx/tickets', { channel: 'phone', subject: 'Mismatch', client_id: other.client_id, sale_id: sale.id })).status).toBe(400);
      expect((await c.post(CX, '/cx/tickets', { channel: 'phone', subject: 'Bad category', category: 'nope' })).status).toBe(400);
    });

    it('limits what people can see and do', async () => {
      const mine = await mkTicket({ subject: 'Raised by sales' }, SALES);
      expect(mine.created_by).toBe((await c.get(SALES, '/me')).body.id);
      const others = await mkTicket({ subject: 'Raised by CX, owned by CX', category: 'enquiry' });
      const list = (await c.get(SALES, '/cx/tickets?page_size=200')).body.data.map((t: any) => t.id);
      expect(list).toContain(mine.id);
      expect(list).not.toContain(others.id);
      expect((await c.get(SALES, `/cx/tickets/${others.id}`)).status).toBe(404);
      expect((await c.post(SALES, `/cx/tickets/${mine.id}/assign`, { owner_id: (await c.get(CX, '/me')).body.id })).status).toBe(403);
      expect((await c.get('staff@triconna.demo', '/cx/tickets')).status).toBe(403);
      expect((await c.get(CX, '/cx/tickets?page_size=200')).body.data.length).toBeGreaterThan(list.length);
      expect((await c.get(COO, '/cx/tickets')).status).toBe(200);
      expect((await c.post(COO, '/cx/tickets', { channel: 'phone', subject: 'Executives read only' })).status).toBe(403);
    });

    it('lets a supervisor reassign and logs it', async () => {
      const t = await mkTicket({ category: 'enquiry' });
      const lead = (await c.get(LEAD, '/me')).body.id;
      expect((await c.post(LEAD, `/cx/tickets/${t.id}/assign`, { owner_id: lead })).status).toBe(201);
      expect((await names(LEAD, 'ticket.assigned')).some((n: any) => n.link.ticket_id === t.id)).toBe(true);
      expect((await c.get(COO, `/audit?action=ticket.assigned&entity_id=${t.id}`)).body.data).toHaveLength(1);
    });
  });

  describe('Working a ticket', () => {
    it('follows the status rules, and resolving needs an explanation', async () => {
      const t = await mkTicket();
      const st = (to: string, note?: string) => c.post(CX, `/cx/tickets/${t.id}/status`, { status: to, note });
      expect((await st('resolved')).status).toBe(400);
      expect((await st('closed', 'x')).status).toBe(422);                 // must be resolved first
      expect((await st('in_progress')).status).toBe(201);
      expect((await st('resolved', 'Receipt reissued')).status).toBe(201);
      expect((await st('in_progress')).status).toBe(422);                 // reopen goes via "open"
      expect((await st('open', 'Client says not fixed')).status).toBe(201);
      expect((await st('resolved', 'Fixed properly')).status).toBe(201);
      expect((await st('closed')).status).toBe(201);
      expect((await st('open')).status).toBe(422);                        // closed is final
      expect((await c.post(CX, `/cx/tickets/${t.id}/messages`, { body: 'late note', kind: 'note' })).status).toBe(409);
      const d = (await c.get(CX, `/cx/tickets/${t.id}`)).body;
      expect(d.messages.filter((m: any) => m.direction === 'system').length).toBeGreaterThanOrEqual(5);
      expect(d.allowed_transitions).toEqual([]);
    });

    it('a staff reply is the first response; notes and client words are not', async () => {
      const t = await mkTicket({ requester_phone: phone() });
      await c.post(CX, `/cx/tickets/${t.id}/messages`, { body: 'Internal: checking with finance', kind: 'note' });
      await c.post(CX, `/cx/tickets/${t.id}/messages`, { body: 'Client called again, upset', kind: 'client_said' });
      expect((await c.get(CX, `/cx/tickets/${t.id}`)).body.first_responded_at).toBeNull();
      await c.post(CX, `/cx/tickets/${t.id}/messages`, { body: 'We are on it and will call you back today.', kind: 'reply' });
      const d = (await c.get(CX, `/cx/tickets/${t.id}`)).body;
      expect(d.first_responded_at).not.toBeNull();
      expect(d.status).toBe('in_progress');
      expect(d.breached_first_response).toBe(false);
      // The client received the reply by SMS; the note stayed internal
      const sent = await raw(`SELECT channel, body FROM outbound_messages WHERE ticket_id = $1`, [t.id]);
      expect(sent).toHaveLength(1);
      expect(sent[0]).toMatchObject({ channel: 'sms' });
      expect(sent[0].body).toMatch(/call you back/);
    });

    it('marks a late first response as a breach', async () => {
      const t = await mkTicket();
      await c.db.system(`UPDATE tickets SET first_response_due_at = now() - interval '5 minutes' WHERE id = $1`, [t.id]);
      await c.post(CX, `/cx/tickets/${t.id}/messages`, { body: 'Sorry for the delay', kind: 'reply' });
      expect((await c.get(CX, `/cx/tickets/${t.id}`)).body.breached_first_response).toBe(true);
    });

    it('stops the SLA clock while waiting for the client and restarts it from what was left', async () => {
      const t = await mkTicket({ priority: 'urgent', requester_phone: phone() });          // urgent runs 24x7: 15 min / 4 h
      const wait = await c.post(CX, `/cx/tickets/${t.id}/status`, { status: 'waiting_client', note: 'Need proof of payment' });
      expect(wait.status).toBe(201);
      let d = (await c.get(CX, `/cx/tickets/${t.id}`)).body;
      expect(d.sla.paused).toBe(true);
      expect(d.sla.resolution.minutes_left).toBeGreaterThan(235);
      // Pretend the client took two days to respond; the due dates must not have moved while paused, and the job must not breach it
      await c.db.system(`UPDATE tickets SET paused_at = now() - interval '2 days', resolution_due_at = now() - interval '47 hours', first_response_due_at = now() - interval '47 hours' WHERE id = $1`, [t.id]);
      await tick();
      expect((await c.get(CX, `/cx/tickets/${t.id}`)).body.breached_resolution).toBe(false);
      const before = Date.now();
      await c.post(CX, `/cx/tickets/${t.id}/messages`, { body: 'Here is the proof, thanks', kind: 'client_said' });   // client replied
      d = (await c.get(CX, `/cx/tickets/${t.id}`)).body;
      expect(d.status).toBe('in_progress');
      expect(d.sla.paused).toBe(false);
      const left = (new Date(d.resolution_due_at).getTime() - before) / 60000;
      expect(left).toBeGreaterThan(235);
      expect(left).toBeLessThan(245);                                                    // about 4 hours from now, not two days ago
    });

    it('changes priority by re-measuring from when the ticket was raised', async () => {
      const t = await mkTicket({ priority: 'low' });
      const before = (await c.get(CX, `/cx/tickets/${t.id}`)).body;
      const up = await c.patch(CX, `/cx/tickets/${t.id}`, { priority: 'urgent' });
      expect(up.body.priority).toBe('urgent');
      expect(new Date(up.body.resolution_due_at).getTime()).toBeLessThan(new Date(before.resolution_due_at).getTime());
      expect((await c.patch(CX, `/cx/tickets/${t.id}`, { priority: 'critical' })).status).toBe(400);
    });
  });

  describe('SLA monitoring and escalation (CX-02)', () => {
    it('flags a breach once, tells the owner and their supervisor, and escalates', async () => {
      const t = await mkTicket({ category: 'enquiry', priority: 'urgent' });
      await c.db.system(`UPDATE tickets SET created_at = now() - interval '5 hours', first_response_due_at = now() - interval '4 hours 45 minutes', resolution_due_at = now() - interval '1 hour' WHERE id = $1`, [t.id]);
      await tick();
      await tick();
      const d = (await c.get(CX, `/cx/tickets/${t.id}`)).body;
      expect(d).toMatchObject({ breached_first_response: true, breached_resolution: true, escalation_level: 1 });
      expect((await names(CX, 'ticket.sla_breached')).filter((n: any) => n.link.ticket_id === t.id)).toHaveLength(1);
      expect((await names(COO, 'ticket.sla_breached')).filter((n: any) => n.link.ticket_id === t.id)).toHaveLength(1);   // the owner's line manager
      expect(d.messages.some((m: any) => m.body === 'Escalated to level 1')).toBe(true);
      expect((await c.get(CX, '/cx/tickets?breached=true&open=true&page_size=200')).body.data.map((x: any) => x.id)).toContain(t.id);
      // Still unresolved a day later: the company executive is told
      await c.db.system(`UPDATE tickets SET escalated_at = now() - interval '2 days' WHERE id = $1`, [t.id]);
      await tick();
      expect((await c.get(CX, `/cx/tickets/${t.id}`)).body.escalation_level).toBe(2);
      expect((await names(COO, 'ticket.escalated')).some((n: any) => n.link.ticket_id === t.id)).toBe(true);
    });

    it('warns the owner once when 80% of the resolution time has gone', async () => {
      const t = await mkTicket({ priority: 'urgent' });                                  // 240 minutes
      await c.db.system(`UPDATE tickets SET created_at = now() - interval '200 minutes', first_response_due_at = now() - interval '185 minutes', first_responded_at = now() - interval '190 minutes', resolution_due_at = now() + interval '40 minutes' WHERE id = $1`, [t.id]);
      await tick();
      await tick();
      const owner = (await c.get(CX, `/cx/tickets/${t.id}`)).body.owner.full_name;
      const who = owner.startsWith('Chioma') ? CX : owner.startsWith('Ifeoma') ? LEAD : null;
      if (who) expect((await names(who, 'ticket.sla_at_risk')).filter((n: any) => n.link.ticket_id === t.id)).toHaveLength(1);
      expect((await raw(`SELECT at_risk_notified_at FROM tickets WHERE id = $1`, [t.id]))[0].at_risk_notified_at).not.toBeNull();
    });

    it('closes tickets left resolved, and asks the client how we did (CX-04)', async () => {
      const t = await mkTicket({ requester_phone: phone() });
      await c.post(CX, `/cx/tickets/${t.id}/status`, { status: 'resolved', note: 'Sorted' });
      await c.db.system(`UPDATE tickets SET resolved_at = now() - interval '5 days' WHERE id = $1`, [t.id]);
      await tick();
      expect((await c.get(CX, `/cx/tickets/${t.id}`)).body.status).toBe('closed');
      const survey = (await raw(`SELECT token FROM csat_responses WHERE ticket_id = $1`, [t.id]))[0];
      expect(survey.token.length).toBeGreaterThan(20);
      const msg = (await raw(`SELECT body FROM outbound_messages WHERE ticket_id = $1 AND body LIKE '%rate our service%'`, [t.id]));
      expect(msg).toHaveLength(1);
      expect(msg[0].body).toContain(`/csat/${survey.token}`);
    });
  });

  describe('Channels', () => {
    const email = (body: object) => c.http.post('/integrations/email/inbound').set('x-inbound-secret', SECRET).send({ company_code: 'TRC', ...body });

    it('only accepts email from the mail provider', async () => {
      expect((await c.http.post('/integrations/email/inbound').send({ company_code: 'TRC', message_id: 'abc', from: 'x@example.com', subject: 's', text: 't' })).status).toBe(401);
      expect((await c.http.post('/integrations/email/inbound').set('x-inbound-secret', 'wrong').send({ company_code: 'TRC', message_id: 'abc', from: 'x@example.com', subject: 's', text: 't' })).status).toBe(401);
    });

    it('turns an email into a ticket, threads replies, ignores duplicates and reopens resolved tickets', async () => {
      const row = (await raw(`SELECT email FROM clients WHERE id = $1`, [sale.client_id]))[0];
      const first = await email({ message_id: '<m1@mail>', from: row.email, from_name: 'Our Client', subject: 'Re: Fwd: Allocation letter', text: 'Please send my allocation letter.' });
      expect(first.body).toMatchObject({ created: true });
      const id = first.body.ticket_id;
      const t = (await c.get(CX, `/cx/tickets/${id}`)).body;
      expect(t).toMatchObject({ channel: 'email', subject: 'Allocation letter', client_id: sale.client_id });
      expect((await email({ message_id: '<m1@mail>', from: row.email, subject: 'x', text: 'again' })).body.duplicate).toBe(true);
      const byRef = await email({ message_id: '<m2@mail>', from: row.email, subject: `Re: [${t.ticket_no}] Allocation letter`, text: 'Any update?' });
      expect(byRef.body).toMatchObject({ ticket_id: id, threaded: true });
      const byHeader = await email({ message_id: '<m3@mail>', from: row.email, subject: 'completely different subject', text: 'Following up', in_reply_to: '<m1@mail>' });
      expect(byHeader.body).toMatchObject({ ticket_id: id, threaded: true });
      expect((await c.get(CX, `/cx/tickets/${id}`)).body.messages.filter((m: any) => m.direction === 'inbound')).toHaveLength(3);
      await c.post(CX, `/cx/tickets/${id}/status`, { status: 'resolved', note: 'Letter sent' });
      await email({ message_id: '<m4@mail>', from: row.email, subject: `Re: [${t.ticket_no}] Allocation letter`, text: 'Still not received' });
      expect((await c.get(CX, `/cx/tickets/${id}`)).body.status).toBe('open');                    // the client's reply reopened it
      expect((await c.get(CX, `/cx/tickets/${id}`)).body.owner).not.toBeNull();
    });

    it('receives tickets raised in Tri-Pay once, and sends replies and outcomes back through the outbox', async () => {
      const data = { ticket_ref: `TPT-${++seq}`, subject: 'Payment shows pending for 2 days', description: 'Uploaded proof on Monday', category: 'payment', sale_ref: sale.sale_no };
      expect((await c.webhook('ticket.created', data)).status).toBe(200);
      expect((await c.webhook('ticket.created', data)).status).toBe(200);
      const list = (await c.get(CX, '/cx/tickets?channel=tripay&page_size=200')).body.data.filter((t: any) => t.subject === data.subject);
      expect(list).toHaveLength(1);
      const t = (await c.get(CX, `/cx/tickets/${list[0].id}`)).body;
      expect(t).toMatchObject({ channel: 'tripay', client_id: sale.client_id, plot_id: sale.plot_id, priority: 'high' });
      await c.post(LEAD, `/cx/tickets/${t.id}/messages`, { body: 'Finance has confirmed it; check the app.', kind: 'reply' });
      await c.post(LEAD, `/cx/tickets/${t.id}/status`, { status: 'resolved', note: 'Confirmed' });
      const out = (await c.get(COO, '/integrations/outbox')).body.data;
      expect(out.some((o: any) => o.topic === 'ticket.replied' && o.payload.ticket_ref === data.ticket_ref)).toBe(true);
      expect(out.some((o: any) => o.topic === 'ticket.status_changed' && o.payload.ticket_ref === data.ticket_ref && o.payload.status === 'resolved')).toBe(true);
      expect(await raw(`SELECT 1 FROM outbound_messages WHERE ticket_id = $1`, [t.id])).toHaveLength(0);   // Tri-Pay delivers it, not SMS
    });
  });

  describe('Surveys and milestones (CX-04, CX-05)', () => {
    it('collects one CSAT answer per ticket from the survey link, with no login', async () => {
      const t = await mkTicket();
      await c.post(CX, `/cx/tickets/${t.id}/status`, { status: 'resolved', note: 'Done' });
      await c.post(CX, `/cx/tickets/${t.id}/status`, { status: 'closed' });
      const { token } = (await raw(`SELECT token FROM csat_responses WHERE ticket_id = $1`, [t.id]))[0];
      expect((await c.http.get(`/public/csat/${token}`)).body).toMatchObject({ answered: false, ticket_no: t.ticket_no });
      expect((await c.http.post(`/public/csat/${token}`).send({ score: 9 })).status).toBe(400);
      expect((await c.http.post(`/public/csat/${token}`).send({ score: 4, comment: 'Good, a bit slow' })).status).toBe(200);
      expect((await c.http.post(`/public/csat/${token}`).send({ score: 1 })).status).toBe(409);
      expect((await c.http.get('/public/csat/not-a-token')).status).toBe(404);
      expect((await c.get(CX, `/cx/tickets/${t.id}`)).body.csat).toMatchObject({ score: 4, comment: 'Good, a bit slow' });
    });

    it('tells the client at allocation, full payment and when documents are ready, once each, with NPS at allocation and documentation', async () => {
      const s = await newSale(43) as any;
      const sent = () => raw(`SELECT channel, body FROM outbound_messages WHERE client_id = $1 AND related_type = 'milestone' ORDER BY created_at`, [s.client_id]);
      let msgs = await sent();
      expect(msgs.map((m: any) => m.channel).sort()).toEqual(['email', 'sms']);
      expect(msgs[0].body).toMatch(/has been allocated to you/);
      expect(msgs[0].body).toContain('/nps/');

      // Pay in full through Tri-Pay
      await c.webhook('plan.published', { sale_ref: s.sale_no, installments: [{ due_date: '2031-01-01', amount_kobo: s.price_kobo }] });
      await c.webhook('payment.confirmed', { payment_id: `MS-${++seq}`, sale_ref: s.sale_no, amount_kobo: s.price_kobo });
      msgs = await sent();
      expect(msgs.some((m: any) => /payment .* is complete/.test(m.body))).toBe(true);
      expect(msgs.filter((m: any) => m.body.includes('/nps/'))).toHaveLength(2);      // allocation only so far (sms + email)

      expect((await c.post('property@triconna.demo', `/plots/${s.plot_id}/status`, { status: 'documented', reason: 'Deed of assignment issued' })).status).toBe(201);
      msgs = await sent();
      expect(msgs.some((m: any) => /documents .* are ready/.test(m.body))).toBe(true);
      expect(await raw(`SELECT milestone FROM client_notifications WHERE sale_id = $1 ORDER BY milestone`, [s.id])).toEqual([{ milestone: 'allocated' }, { milestone: 'documented' }, { milestone: 'fully_paid' }]);
      expect(await raw(`SELECT milestone FROM nps_surveys WHERE sale_id = $1 ORDER BY milestone`, [s.id])).toEqual([{ milestone: 'allocated' }, { milestone: 'documented' }]);

      const { token } = (await raw(`SELECT token FROM nps_surveys WHERE sale_id = $1 AND milestone = 'allocated'`, [s.id]))[0];
      expect((await c.http.post(`/public/nps/${token}`).send({ score: 11 })).status).toBe(400);
      expect((await c.http.post(`/public/nps/${token}`).send({ score: 9, comment: 'Smooth' })).status).toBe(200);
      expect((await c.http.post(`/public/nps/${token}`).send({ score: 2 })).status).toBe(409);
    });
  });

  describe('Settings, dashboard and reports', () => {
    it('lets the Head of CX tune categories and SLA policies; agents cannot', async () => {
      expect((await c.put(CX, '/cx/sla-policies/low', { first_response_minutes: 60, resolution_minutes: 600, business_hours: true })).status).toBe(403);
      expect((await c.put(LEAD, '/cx/sla-policies/low', { first_response_minutes: 600, resolution_minutes: 60, business_hours: true })).status).toBe(400);
      expect((await c.put(LEAD, '/cx/sla-policies/bogus', { first_response_minutes: 1, resolution_minutes: 2, business_hours: true })).status).toBe(404);
      const ok = await c.put(LEAD, '/cx/sla-policies/low', { first_response_minutes: 120, resolution_minutes: 1200, business_hours: false });
      expect(ok.status).toBe(200);
      const t = await mkTicket({ priority: 'low' });
      const d = (await c.get(CX, `/cx/tickets/${t.id}`)).body;
      expect(d.sla.policy).toMatchObject({ first_response_minutes: 120, business_hours: false });
      expect(Math.round((new Date(d.first_response_due_at).getTime() - new Date(d.created_at).getTime()) / 60000)).toBe(120);
      expect((await c.get(COO, '/audit?action=sla_policy.changed')).body.data[0].before.first_response_minutes).toBe(480);
      expect((await c.put(LEAD, '/cx/categories', { key: 'refund', name: 'Refund request', default_priority: 'high', owner_role: 'finance_officer' })).status).toBe(200);
      expect((await mkTicket({ category: 'refund' })).priority).toBe('high');
      expect((await c.put(CX, '/cx/categories', { key: 'x1', name: 'Nope' })).status).toBe(403);
    });

    it('summarises the work: open by priority, breaches, volume, SLA compliance, CSAT and NPS', async () => {
      const dash = (await c.get(CX, '/cx/dashboard')).body;
      expect(dash.open).toBeGreaterThan(5);
      expect(dash.breached).toBeGreaterThanOrEqual(1);
      expect(Object.keys(dash.open_by_priority)).toEqual(['urgent', 'high', 'normal', 'low']);
      expect(dash.raised_this_month).toBeGreaterThan(10);
      expect(dash.csat_90_days.responses).toBeGreaterThanOrEqual(1);
      const salesDash = (await c.get(SALES, '/cx/dashboard')).body;
      expect(salesDash.open).toBeLessThan(dash.open);                                    // scoped to their own tickets
      const rep = (await c.get(LEAD, '/cx/reports/summary')).body;
      expect(rep.volume.length).toBeGreaterThan(2);
      expect(rep.sla.closed).toBeGreaterThan(0);
      expect(rep.sla.compliance_pct).toBeGreaterThanOrEqual(0);
      expect(rep.csat.average).toBeGreaterThan(0);
      expect(rep.nps).toMatchObject({ responses: 1, promoters: 1, score: 100 });
      expect((await c.get(COO, '/dashboards/executive')).body.tickets.open).toBeGreaterThan(5);
    });
  });
});
