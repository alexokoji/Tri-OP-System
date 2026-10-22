import { randomUUID } from 'node:crypto';
import { InspectionsService, instant } from '../src/modules/inventory/inspections.service';
import { buildSchedule, planTotal } from '../src/modules/inventory/plans';
import { boot, Ctx, freshPlot } from './helpers';

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 1)]);
const PDF = Buffer.from('%PDF-1.4\n%test\n');
const day = (n: number) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);

describe('Inventory: plans, layout, titles, inspections, plot requests, CRM delete', () => {
  let c: Ctx;
  let plotIdx = 20;     // spread the tests over different available plots
  beforeAll(async () => { c = await boot(); });
  afterAll(async () => { await c.app.close(); });

  const estates = async () => (await c.get('property@triconna.demo', '/estates')).body.data as any[];
  const raw = async (sql: string, p: any[] = []) => (await c.db.system(sql, p)).rows;
  const me = async (email: string) => (await c.get(email, '/me')).body.id as string;
  /** A plot of an estate that has the given plan synced (a unique plan per call so tests do not collide). */
  async function planned(plan: { months: number; deposit_pct?: number; uplift_pct?: number }) {
    const plot = await freshPlot(c, plotIdx++);
    const full = (await c.get('property@triconna.demo', `/plots/${plot.id}`)).body;
    const estate = (await c.get('property@triconna.demo', `/estates/${full.estate_id}`)).body;
    const ref = `T-${randomUUID().slice(0, 8)}`;
    const r = await c.webhook('plan.template.synced', { estate_ref: estate.tripay_estate_ref ?? estate.code, plans: [{ plan_ref: ref, name: `Test ${ref}`, ...plan }] });
    expect(r.status).toBe(200);
    return { plot, estate, ref };
  }
  async function sale(planRef?: string, plotId?: string, name = 'Sale Buyer') {
    const plot = plotId ? { id: plotId } : await freshPlot(c, plotIdx++);
    const client = (await c.post('sales.manager@triconna.demo', '/clients', { name, phone: `0805${Math.floor(1000000 + Math.random() * 8999999)}` })).body;
    const r = await c.post('sales.manager@triconna.demo', '/sales', { client_id: client.id, plot_id: plot.id, plan_ref: planRef });
    expect(r.status).toBe(201);
    return { sale: r.body.sale, client, plotId: plot.id as string };
  }

  describe('INV-05 plans and prices from Tri-Pay', () => {
    it('stores plan templates from a signed event, once, and updates them on a later event', async () => {
      const e = (await estates())[0];
      const ref = `T-${randomUUID().slice(0, 6)}`;
      const evt = `plan-${ref}`;
      const body = { estate_ref: e.tripay_estate_ref, plans: [{ plan_ref: ref, name: '4-month plan', months: 4, deposit_pct: 25, uplift_pct: 3 }] };
      expect((await c.webhook('plan.template.synced', body, evt)).body.status).toBe('processed');
      expect((await c.webhook('plan.template.synced', body, evt)).body.status).toBe('duplicate');
      const list = (await c.get('property@triconna.demo', `/estates/${e.id}/plans`)).body;
      const p = list.plans.find((x: any) => x.plan_ref === ref);
      expect(p).toMatchObject({ name: '4-month plan', months: 4, deposit_pct: 25, uplift_pct: 3, active: true });
      await c.webhook('plan.template.synced', { estate_ref: e.code, plans: [{ ...body.plans[0], name: '4-month plan (new)', uplift_pct: 4 }] });
      const again = (await c.get('property@triconna.demo', `/estates/${e.id}/plans`)).body.plans.filter((x: any) => x.plan_ref === ref);
      expect(again).toHaveLength(1);
      expect(again[0]).toMatchObject({ name: '4-month plan (new)', uplift_pct: 4 });
      expect((await c.webhook('plan.template.removed', { estate_ref: e.code, plan_ref: ref })).status).toBe(200);
      expect((await c.get('property@triconna.demo', `/estates/${e.id}/plans`)).body.plans.some((x: any) => x.plan_ref === ref)).toBe(false);
    });

    it('refuses events for an unknown estate or with invalid terms', async () => {
      const e = (await estates())[0];
      expect((await c.webhook('plan.template.synced', { estate_ref: 'NOPE', plans: [{ plan_ref: 'X', name: 'X', months: 3 }] })).status).toBe(404);
      expect((await c.webhook('plan.template.synced', { estate_ref: e.code, plans: [{ plan_ref: 'X', name: 'X', months: 3, deposit_pct: 150 }] })).status).toBe(400);
      expect((await c.webhook('plan.template.synced', { estate_ref: e.code, plans: [{ name: 'No ref', months: 3 }] })).status).toBe(400);
      expect((await c.webhook('estate.prices.synced', { estate_ref: e.code, prices: [] })).status).toBe(400);
    });

    it('lists plans only for people who can see inventory', async () => {
      const e = (await estates())[0];
      expect((await c.get('staff@triconna.demo', `/estates/${e.id}/plans`)).status).toBe(403);
      expect((await c.get('sales1@triconna.demo', `/estates/${e.id}/plans`)).status).toBe(200);
      expect((await c.get('property@triconna.demo', '/estates/00000000-0000-4000-8000-000000000000/plans')).status).toBe(404);
    });

    it('price sync moves unsold plots but not sold ones, and old sales keep their price', async () => {
      const unsold = await freshPlot(c, plotIdx++);
      const full = (await c.get('property@triconna.demo', `/plots/${unsold.id}`)).body;
      const estate = (await c.get('property@triconna.demo', `/estates/${full.estate_id}`)).body;
      const sold = await sale(undefined, unsold.id);
      const other = (await c.get('property@triconna.demo', `/plots?estate_id=${full.estate_id}&status=available&page_size=200`)).body.data
        .find((p: any) => Number(p.size_sqm) === Number(full.size_sqm));
      const newPrice = full.price_kobo + 50_000_000;
      const r = await c.webhook('estate.prices.synced', { estate_ref: estate.code, prices: [{ size_sqm: Number(full.size_sqm), price_kobo: newPrice }] });
      expect(r.status).toBe(200);
      expect((await c.get('property@triconna.demo', `/plots/${unsold.id}`)).body.price_kobo).toBe(full.price_kobo);   // sold plot keeps its price
      if (other) expect((await c.get('property@triconna.demo', `/plots/${other.id}`)).body.price_kobo).toBe(newPrice);
      expect((await c.get('sales.manager@triconna.demo', `/sales/${sold.sale.id}`)).body.price_kobo).toBe(sold.sale.price_kobo);
      const prices = (await c.get('property@triconna.demo', `/estates/${estate.id}/plans`)).body.prices;
      expect(prices.find((p: any) => p.size_sqm === Number(full.size_sqm)).price_kobo).toBe(newPrice);
    });

    it('generates the sale price and schedule from the chosen plan (FIN-01)', async () => {
      const { plot, ref } = await planned({ months: 6, deposit_pct: 40, uplift_pct: 5 });
      const s = await sale(ref, plot.id);
      expect(s.sale.price_kobo).toBe(planTotal(plot.price_kobo, 5));
      expect(s.sale.list_price_kobo).toBe(plot.price_kobo);
      const detail = (await c.get('sales.manager@triconna.demo', `/sales/${s.sale.id}`)).body;
      expect(detail.installments).toHaveLength(7);
      expect(detail.installments.reduce((n: number, i: any) => n + i.amount_kobo, 0)).toBe(s.sale.price_kobo);
      expect(detail.installments[0].amount_kobo).toBe(buildSchedule(s.sale.price_kobo, { months: 6, deposit_pct: 40, uplift_pct: 5 }, day(0))[0].amount_kobo);
      expect(s.sale.deposit_kobo).toBe(detail.installments[0].amount_kobo);
      const sent = (await c.get('coo@triconna.demo', '/integrations/outbox')).body.data.find((o: any) => o.topic === 'sale.created' && o.payload.sale_ref === s.sale.sale_no);
      expect(sent.payload.installments).toHaveLength(7);
    });

    it('refuses a plan that is not one of the estate\'s plans', async () => {
      const { plot } = await planned({ months: 3, deposit_pct: 50 });
      const client = (await c.post('sales.manager@triconna.demo', '/clients', { name: 'Wrong Plan', phone: '08051112222' })).body;
      expect((await c.post('sales.manager@triconna.demo', '/sales', { client_id: client.id, plot_id: plot.id, plan_ref: 'NOT-A-PLAN' })).status).toBe(400);
    });

    it('lets inventory staff ask for a sync and plays it back in the preview', async () => {
      const e = (await estates())[1];
      const ref = `T-${randomUUID().slice(0, 6)}`;
      const r = await c.post('property@triconna.demo', `/estates/${e.id}/tripay-sync`, { plans: [{ plan_ref: ref, name: 'Sim plan', months: 2, deposit_pct: 50, uplift_pct: 0 }] });
      expect(r.status).toBe(201);
      expect(r.body.events[0]).toMatchObject({ type: 'plan.template.synced', status: 'processed' });
      expect((await c.get('property@triconna.demo', `/estates/${e.id}/plans`)).body.plans.some((p: any) => p.plan_ref === ref)).toBe(true);
      expect((await c.post('sales1@triconna.demo', `/estates/${e.id}/tripay-sync`, { plans: [] })).status).toBe(403);
    });

    it('shows each estate with its plans and prices in the estate list', async () => {
      const list = await estates();
      expect(list.every((e: any) => Array.isArray(e.plans) && Array.isArray(e.prices))).toBe(true);
      expect(list.some((e: any) => e.plans.length > 0 && e.prices.length > 0)).toBe(true);
    });
  });

  describe('INV-06 survey plan layout map', () => {
    it('uploads a survey plan image, places plots and lists markers with their status', async () => {
      const e = (await estates())[2];
      const up = await c.http.post('/files').set('authorization', `Bearer ${await c.as('property@triconna.demo')}`).attach('file', PNG, 'survey.png');
      expect(up.status).toBe(201);
      expect((await c.http.put(`/estates/${e.id}/layout`).set('authorization', `Bearer ${await c.as('sales1@triconna.demo')}`).send({ file: up.body.ref })).status).toBe(403);
      const set = await c.put('property@triconna.demo', `/estates/${e.id}/layout`, { file: up.body.ref });
      expect(set.status).toBe(200);
      expect(set.body.file.name).toBe('survey.png');
      const plot = (await c.get('property@triconna.demo', `/plots?estate_id=${e.id}&page_size=5`)).body.data[0];
      expect((await c.put('property@triconna.demo', `/plots/${plot.id}/position`, { x: 120, y: 5 })).status).toBe(400);
      expect((await c.put('property@triconna.demo', `/plots/${plot.id}/position`, { x: 31.5, y: 62 })).status).toBe(200);
      const lay = (await c.get('sales1@triconna.demo', `/estates/${e.id}/layout`)).body;
      expect(lay.markers).toEqual([expect.objectContaining({ plot_id: plot.id, x: 31.5, y: 62, status: plot.status })]);
      // anyone who may see inventory can open the image
      const dl = await c.http.get(set.body.file.download_url).set('authorization', `Bearer ${await c.as('sales1@triconna.demo')}`);
      expect(dl.status).toBe(200);
      expect((await c.get('property@triconna.demo', `/plots/${plot.id}`)).body.map_x).toBe(31.5);
      expect((await c.put('property@triconna.demo', `/plots/${plot.id}/position`, { x: null, y: null })).status).toBe(200);
      expect((await c.get('property@triconna.demo', `/estates/${e.id}/layout`)).body.markers).toHaveLength(0);
    });

    it('refuses a file that is not an image, and markers before a plan exists', async () => {
      const e = (await estates())[3];
      const plot = (await c.get('property@triconna.demo', `/plots?estate_id=${e.id}&page_size=1`)).body.data[0];
      expect((await c.put('property@triconna.demo', `/plots/${plot.id}/position`, { x: 10, y: 10 })).status).toBe(400);
      const pdf = await c.http.post('/files').set('authorization', `Bearer ${await c.as('property@triconna.demo')}`).attach('file', PDF, 'plan.pdf');
      expect((await c.put('property@triconna.demo', `/estates/${e.id}/layout`, { file: pdf.body.ref })).status).toBe(415);
      expect((await c.get('property@triconna.demo', `/estates/${e.id}/layout`)).body.file).toBeNull();
    });

    it('removing the plan clears the markers', async () => {
      const e = (await estates())[4];
      const up = await c.http.post('/files').set('authorization', `Bearer ${await c.as('property@triconna.demo')}`).attach('file', PNG, 'a.png');
      await c.put('property@triconna.demo', `/estates/${e.id}/layout`, { file: up.body.ref });
      const plot = (await c.get('property@triconna.demo', `/plots?estate_id=${e.id}&page_size=1`)).body.data[0];
      await c.put('property@triconna.demo', `/plots/${plot.id}/position`, { x: 5, y: 5 });
      const del = await c.http.delete(`/estates/${e.id}/layout`).set('authorization', `Bearer ${await c.as('property@triconna.demo')}`);
      expect(del.status).toBe(200);
      expect(del.body.file).toBeNull();
      expect(del.body.markers).toHaveLength(0);
    });
  });

  describe('INV-08 title tracking', () => {
    async function paidSale() {
      const s = await sale(undefined, undefined, 'Title Buyer');
      const r = await c.webhook('payment.confirmed', { payment_id: `TP-PAY-${randomUUID().slice(0, 8)}`, sale_ref: s.sale.sale_no, amount_kobo: s.sale.price_kobo, receipt_ref: 'R1' });
      expect(r.status).toBe(200);
      return s;
    }

    it('starts title documentation when a plot is fully paid, then documents the plot when all three are issued and tells the client', async () => {
      const s = await paidSale();
      const t = (await c.get('property@triconna.demo', `/plots/${s.plotId}/titles`)).body;
      expect(t.tracked).toBe(true);
      expect(Object.keys(t.docs)).toEqual(['survey', 'deed', 'cofo']);
      expect(Object.values(t.docs).every((d: any) => d.status === 'pending')).toBe(true);
      expect(await raw(`SELECT 1 FROM tasks WHERE linked_type = 'plot_titles' AND linked_id = $1`, [s.plotId])).toHaveLength(1);
      const list = (await c.get('property@triconna.demo', '/title-documents?doc_status=pending')).body.data;
      expect(list.find((x: any) => x.id === s.plotId)).toMatchObject({ plot_status: 'fully_paid', client_name: 'Title Buyer' });

      const step1 = await c.put('property@triconna.demo', `/plots/${s.plotId}/titles`, { survey: { status: 'issued' }, deed: { status: 'in_progress', expected_date: day(14) } });
      expect(step1.status).toBe(200);
      expect(step1.body.plot_status).toBe('fully_paid');
      expect(step1.body.docs.survey.issued_date).toBe(day(0));
      expect(step1.body.docs.deed.expected_date).toBe(day(14));
      expect((await c.get('property@triconna.demo', '/title-documents?doc_status=in_progress')).body.data.some((x: any) => x.id === s.plotId)).toBe(true);
      expect((await c.put('property@triconna.demo', `/plots/${s.plotId}/titles`, { cofo: { status: 'issued', issued_date: day(-3) } })).body.plot_status).toBe('fully_paid');
      const done = await c.put('property@triconna.demo', `/plots/${s.plotId}/titles`, { deed: { status: 'issued', issued_date: day(-1) } });
      expect(done.body.plot_status).toBe('documented');
      expect((await c.get('property@triconna.demo', `/plots/${s.plotId}`)).body.status).toBe('documented');
      expect(await raw(`SELECT 1 FROM client_notifications WHERE sale_id = $1 AND milestone = 'documented'`, [s.sale.id])).toHaveLength(1);
      expect(await raw(`SELECT 1 FROM outbound_messages WHERE related_type = 'milestone' AND related_id = $1 AND body LIKE '%are ready%'`, [s.sale.id])).not.toHaveLength(0);
      expect((await c.put('property@triconna.demo', `/plots/${s.plotId}/titles`, { deed: { status: 'pending' } })).status).toBe(409);
      expect((await c.get('property@triconna.demo', '/title-documents?plot_status=documented')).body.data.some((x: any) => x.id === s.plotId)).toBe(true);
    });

    it('validates, enforces permissions, and tracks only fully paid plots', async () => {
      const s = await paidSale();
      expect((await c.put('sales1@triconna.demo', `/plots/${s.plotId}/titles`, { survey: { status: 'issued' } })).status).toBe(403);
      expect((await c.put('property@triconna.demo', `/plots/${s.plotId}/titles`, {})).status).toBe(400);
      expect((await c.put('property@triconna.demo', `/plots/${s.plotId}/titles`, { survey: { status: 'done' } })).status).toBe(400);
      expect((await c.put('property@triconna.demo', `/plots/${s.plotId}/titles`, { survey: { status: 'issued', issued_date: day(5) } })).status).toBe(400);
      const open = await freshPlot(c, plotIdx++);
      expect((await c.put('property@triconna.demo', `/plots/${open.id}/titles`, { survey: { status: 'issued' } })).status).toBe(409);
      expect((await c.get('property@triconna.demo', `/plots/${open.id}/titles`)).body).toMatchObject({ tracked: false, docs: null });
      expect((await c.get('staff@triconna.demo', '/title-documents')).status).toBe(403);
    });

    it('labels the third document by the plot\'s title type', async () => {
      const s = await paidSale();
      await c.db.system(`UPDATE plots SET title_type = 'Governor''s Consent' WHERE id = $1`, [s.plotId]);
      expect((await c.get('property@triconna.demo', `/plots/${s.plotId}/titles`)).body.docs.cofo.label).toBe("Governor's Consent");
    });
  });

  describe('INV-09 site inspections', () => {
    async function newLead(owner = 'sales1@triconna.demo') {
      const r = await c.post(owner, '/leads', { name: `Inspect ${randomUUID().slice(0, 4)}`, phone: `0806${Math.floor(1000000 + Math.random() * 8999999)}`, assigned_to: await me(owner) });
      expect(r.status).toBe(201);
      return r.body;
    }
    const slot = (() => { let n = 0; return () => `${String(8 + (n++ % 12)).padStart(2, '0')}:15`; })();

    it('books from a lead (moving it to Inspection), refuses a clash and the past, and tells the officer', async () => {
      const lead = await newLead();
      const estate = (await estates())[0];
      const officer = await me('sales2@triconna.demo');
      const t = slot();
      const b = await c.post('sales.manager@triconna.demo', '/inspections', { lead_id: lead.id, estate_id: estate.id, date: day(2), time: t, officer_id: officer, notes: 'Bring the survey plan' });
      expect(b.status).toBe(201);
      expect(b.body).toMatchObject({ status: 'scheduled', officer_id: officer, estate_name: estate.name, who_name: lead.name });
      expect((await c.get('sales1@triconna.demo', `/leads/${lead.id}`)).body.stage_key).toBe('inspection');
      const note = (await c.get('sales2@triconna.demo', '/notifications')).body.data.find((n: any) => n.type === 'inspection.booked');
      expect(note.title).toContain(lead.name);
      const other = await newLead();
      expect((await c.post('sales.manager@triconna.demo', '/inspections', { lead_id: other.id, estate_id: estate.id, date: day(2), time: t, officer_id: officer })).status).toBe(409);
      expect((await c.post('sales.manager@triconna.demo', '/inspections', { lead_id: other.id, estate_id: estate.id, date: day(-1), time: '10:00', officer_id: officer })).status).toBe(400);
      expect((await c.post('sales.manager@triconna.demo', '/inspections', { estate_id: estate.id, date: day(2), time: '10:00' })).status).toBe(400);
      expect((await c.post('cx@triconna.demo', '/inspections', { lead_id: other.id, estate_id: estate.id, date: day(3), time: '10:00' })).status).toBe(403);
      expect((await c.post('sales1@triconna.demo', '/inspections', { lead_id: other.id, estate_id: estate.id, date: day(3), time: '10:00', officer_id: officer })).status).toBe(403);
    });

    it('books from a client too, and lists by officer and period', async () => {
      const s = await sale(undefined, undefined, 'Inspecting Client');
      const estate = (await estates())[1];
      const officer = await me('property@triconna.demo');
      const b = await c.post('property@triconna.demo', '/inspections', { client_id: s.client.id, estate_id: estate.id, date: day(5), time: slot(), officer_id: officer });
      expect(b.status).toBe(201);
      const list = (await c.get('property@triconna.demo', `/inspections?from=${day(4)}&to=${day(6)}&officer_id=${officer}`)).body.data;
      expect(list.map((x: any) => x.id)).toContain(b.body.id);
      expect((await c.get('property@triconna.demo', `/inspections?status=cancelled&from=${day(4)}&to=${day(6)}`)).body.data.some((x: any) => x.id === b.body.id)).toBe(false);
    });

    it('records the outcome and moves the lead along the pipeline', async () => {
      const estate = (await estates())[0];
      const interested = await newLead();
      const a = (await c.post('sales1@triconna.demo', '/inspections', { lead_id: interested.id, estate_id: estate.id, date: day(1), time: slot() })).body;
      expect((await c.post('sales1@triconna.demo', `/inspections/${a.id}/outcome`, { outcome: 'x' })).status).toBe(400);
      const done = await c.post('sales1@triconna.demo', `/inspections/${a.id}/outcome`, { outcome: 'Loved the corner plot' });
      expect(done.status).toBe(201);
      expect(done.body).toMatchObject({ status: 'completed', result: 'interested', lead_moved_to: 'negotiation' });
      const lead = (await c.get('sales1@triconna.demo', `/leads/${interested.id}`)).body;
      expect(lead.stage_key).toBe('negotiation');
      expect(lead.interactions.some((i: any) => i.type === 'visit' && i.summary.includes('Loved the corner plot'))).toBe(true);
      expect((await c.post('sales1@triconna.demo', `/inspections/${a.id}/outcome`, { outcome: 'again please' })).status).toBe(409);

      const no = await newLead();
      const b = (await c.post('sales1@triconna.demo', '/inspections', { lead_id: no.id, estate_id: estate.id, date: day(1), time: slot() })).body;
      const lost = await c.post('sales1@triconna.demo', `/inspections/${b.id}/outcome`, { outcome: 'Too far from work', result: 'not_interested' });
      expect(lost.body.lead_moved_to).toBe('lost');
      const l2 = (await c.get('sales1@triconna.demo', `/leads/${no.id}`)).body;
      expect(l2).toMatchObject({ stage_key: 'lost', lost_reason: 'Too far from work' });

      const maybe = await newLead();
      const m = (await c.post('sales1@triconna.demo', '/inspections', { lead_id: maybe.id, estate_id: estate.id, date: day(1), time: slot() })).body;
      await c.post('sales1@triconna.demo', `/inspections/${m.id}/outcome`, { outcome: 'Needs to talk to family', result: 'undecided' });
      expect((await c.get('sales1@triconna.demo', `/leads/${maybe.id}`)).body.stage_key).toBe('inspection');
    });

    it('cancels with a reason, reschedules, and keeps other people\'s inspections private', async () => {
      const lead = await newLead();
      const estate = (await estates())[0];
      const i = (await c.post('sales1@triconna.demo', '/inspections', { lead_id: lead.id, estate_id: estate.id, date: day(3), time: slot() })).body;
      expect((await c.get('sales2@triconna.demo', `/inspections/${i.id}`)).status).toBe(404);
      expect((await c.get('sales.manager@triconna.demo', `/inspections/${i.id}`)).status).toBe(200);
      const moved = await c.patch('sales1@triconna.demo', `/inspections/${i.id}`, { date: day(4), time: '16:45' });
      expect(moved.body).toMatchObject({ scheduled_date: day(4), scheduled_time: '16:45' });
      expect((await c.post('sales1@triconna.demo', `/inspections/${i.id}/cancel`, {})).status).toBe(400);
      const cancelled = await c.post('sales1@triconna.demo', `/inspections/${i.id}/cancel`, { reason: 'Client is travelling' });
      expect(cancelled.body.status).toBe('cancelled');
      expect((await c.patch('sales1@triconna.demo', `/inspections/${i.id}`, { time: '09:00' })).status).toBe(409);
      expect((await c.get('sales2@triconna.demo', '/inspections')).body.data.some((x: any) => x.id === i.id)).toBe(false);
    });

    it('reminds the officer and the client once, and chases a missing outcome', async () => {
      const lead = await newLead();
      const estate = (await estates())[0];
      const t = slot();
      const i = (await c.post('sales1@triconna.demo', '/inspections', { lead_id: lead.id, estate_id: estate.id, date: day(1), time: t })).body;
      const svc = c.app.get(InspectionsService);
      const run = (now: number) => c.db.runInTenant(i.company_id, undefined, () => svc.runReminders(now));
      const at = instant(day(1), t);
      const sentAt = async () => (await raw(`SELECT reminder_sent_at FROM site_inspections WHERE id = $1`, [i.id]))[0].reminder_sent_at;
      await run(at - 30 * 3_600_000);                                                 // too early
      expect(await sentAt()).toBeNull();
      expect((await run(at - 3 * 3_600_000)).reminded).toBeGreaterThanOrEqual(1);
      const first = await sentAt();
      expect(first).not.toBeNull();
      expect(await raw(`SELECT 1 FROM outbound_messages WHERE related_type = 'inspection' AND related_id = $1`, [i.id])).toHaveLength(1);
      await run(at - 2 * 3_600_000);                                                  // only once
      expect(await sentAt()).toEqual(first);
      expect(await raw(`SELECT 1 FROM outbound_messages WHERE related_type = 'inspection' AND related_id = $1`, [i.id])).toHaveLength(1);
      expect((await run(at + 5 * 3_600_000)).chased).toBeGreaterThanOrEqual(1);
      const mine = (await c.get('sales1@triconna.demo', '/notifications')).body.data.map((n: any) => n.type);
      expect(mine).toContain('inspection.reminder');
      expect(mine).toContain('inspection.overdue');
    });
  });

  describe('Plot transfer, restructure and revocation', () => {
    const approve = async (approvalId: string, who = 'opsdirector@triconna.demo') => c.post(who, `/approvals/${approvalId}/approve`, {});
    async function pay(saleNo: string, amount: number) {
      return c.webhook('payment.confirmed', { payment_id: `TP-PAY-${randomUUID().slice(0, 8)}`, sale_ref: saleNo, amount_kobo: amount, receipt_ref: 'R' });
    }

    it('transfers a plot to another client after approval, pushes it to Tri-Pay and awaits the letter', async () => {
      const s = await sale(undefined, undefined, 'Seller One');
      const to = (await c.post('sales.manager@triconna.demo', '/clients', { name: 'Receiver Two', phone: '08057000001' })).body;
      expect((await c.post('finance1@triconna.demo', `/sales/${s.sale.id}/requests`, { type: 'transfer', to_client_id: to.id, reason: 'Sold on' })).status).toBe(403);
      expect((await c.post('sales.manager@triconna.demo', `/sales/${s.sale.id}/requests`, { type: 'transfer', reason: 'Sold on' })).status).toBe(400);
      expect((await c.post('sales.manager@triconna.demo', `/sales/${s.sale.id}/requests`, { type: 'transfer', to_client_id: s.client.id, reason: 'Same person' })).status).toBe(400);
      const r = await c.post('sales.manager@triconna.demo', `/sales/${s.sale.id}/requests`, { type: 'transfer', to_client_id: to.id, reason: 'Sold on to a relative' });
      expect(r.status).toBe(201);
      expect(r.body).toMatchObject({ status: 'pending', type: 'transfer', letter_status: 'pending', from_client_name: 'Seller One', to_client_name: 'Receiver Two' });
      expect((await c.post('sales.manager@triconna.demo', `/sales/${s.sale.id}/requests`, { type: 'revocation', reason: 'Second request' })).status).toBe(409);
      expect((await c.get('sales.manager@triconna.demo', `/sales/${s.sale.id}`)).body.client_name).toBe('Seller One');   // nothing changes before approval

      const inbox = (await c.get('opsdirector@triconna.demo', '/approvals/inbox')).body.data;
      const ap = inbox.find((a: any) => a.id === r.body.approval_id);
      expect(ap).toMatchObject({ doc_type: 'transfer', doc_id: s.sale.id });
      expect((await approve(r.body.approval_id, 'sales.manager@triconna.demo')).status).toBe(403);   // not an approver
      expect((await approve(r.body.approval_id)).status).toBe(201);

      expect((await c.get('sales.manager@triconna.demo', `/sales/${s.sale.id}`)).body.client_name).toBe('Receiver Two');
      expect((await c.get('property@triconna.demo', `/plots/${s.plotId}`)).body.sale.client_name).toBe('Receiver Two');
      const done = (await c.get('sales.manager@triconna.demo', `/sale-requests/${r.body.id}`)).body;
      expect(done.status).toBe('applied');
      const out = (await c.get('coo@triconna.demo', '/integrations/outbox')).body.data.find((o: any) => o.topic === 'plot.transferred' && o.payload.sale_ref === s.sale.sale_no);
      expect(out.payload).toMatchObject({ from_client: { name: 'Seller One' }, to_client: { name: 'Receiver Two' }, reason: 'Sold on to a relative' });
      expect((await c.get('sales.manager@triconna.demo', `/clients/${to.id}`)).body.interactions.some((i: any) => i.summary.includes('transferred from Seller One'))).toBe(true);
      const l = await c.post('sales.manager@triconna.demo', `/sale-requests/${r.body.id}/letter`, { code: 'DOC-TEST-1' });
      expect(l.body).toMatchObject({ letter_status: 'issued', letter_code: 'DOC-TEST-1' });
      expect((await c.get('auditor@triconna.demo', '/sale-requests')).body.data.some((x: any) => x.id === r.body.id)).toBe(true);
    });

    it('a rejected request changes nothing and frees the sale for a new request', async () => {
      const s = await sale(undefined, undefined, 'Stays Put');
      const r = await c.post('sales.manager@triconna.demo', `/sales/${s.sale.id}/requests`, { type: 'revocation', reason: 'Client asked', refund_kobo: 0 });
      expect((await c.post('opsdirector@triconna.demo', `/approvals/${r.body.approval_id}/reject`, {})).status).toBe(400);   // a reason is required
      expect((await c.post('opsdirector@triconna.demo', `/approvals/${r.body.approval_id}/reject`, { comment: 'Client has paid' })).status).toBe(201);
      const after = (await c.get('sales.manager@triconna.demo', `/sale-requests/${r.body.id}`)).body;
      expect(after).toMatchObject({ status: 'rejected', decision_note: 'Client has paid' });
      expect((await c.get('sales.manager@triconna.demo', `/sales/${s.sale.id}`)).body.status).toBe('active');
      expect((await c.post('sales.manager@triconna.demo', `/sales/${s.sale.id}/requests`, { type: 'revocation', reason: 'Again', refund_kobo: 0 })).status).toBe(201);
    });

    it('restructures the unpaid balance to another plan and keeps what was paid', async () => {
      const a = await planned({ months: 6, deposit_pct: 40, uplift_pct: 5 });
      const s = await sale(a.ref, a.plot.id, 'Restructure Buyer');
      const dep = s.sale.deposit_kobo;
      expect((await pay(s.sale.sale_no, dep + 1_000_000)).status).toBe(200);
      const estatePlans = (await c.get('property@triconna.demo', `/estates/${a.estate.id}/plans`)).body.plans;
      const outright = estatePlans.find((p: any) => p.months === 0);
      if (outright) expect((await c.post('sales.manager@triconna.demo', `/sales/${s.sale.id}/requests`, { type: 'restructure', plan_ref: outright.plan_ref, reason: 'x1' })).status).toBe(400);
      expect((await c.post('sales.manager@triconna.demo', `/sales/${s.sale.id}/requests`, { type: 'restructure', plan_ref: 'NOPE', reason: 'x2' })).status).toBe(400);
      const target = `T-${randomUUID().slice(0, 6)}`;
      await c.webhook('plan.template.synced', { estate_ref: a.estate.code, plans: [{ plan_ref: target, name: '12-month test', months: 12, deposit_pct: 10, uplift_pct: 0 }] });
      const r = await c.post('sales.manager@triconna.demo', `/sales/${s.sale.id}/requests`, { type: 'restructure', plan_ref: target, reason: 'Client lost income' });
      expect(r.status).toBe(201);
      expect((await approve(r.body.approval_id)).status).toBe(201);
      const detail = (await c.get('sales.manager@triconna.demo', `/sales/${s.sale.id}`)).body;
      expect(detail.installments.reduce((n: number, i: any) => n + i.amount_kobo, 0)).toBe(s.sale.price_kobo);
      expect(detail.installments.reduce((n: number, i: any) => n + i.paid_kobo, 0)).toBe(dep + 1_000_000);
      expect(detail.installments.filter((i: any) => i.paid_kobo === 0)).toHaveLength(12);
      expect(detail.price_kobo).toBe(s.sale.price_kobo);
      const row = (await c.get('sales.manager@triconna.demo', '/sales')).body.data.find((x: any) => x.id === s.sale.id);
      expect(row).toMatchObject({ plan_ref: target, plan_name: '12-month test (restructured)' });
      const out = (await c.get('coo@triconna.demo', '/integrations/outbox')).body.data.find((o: any) => o.topic === 'plan.restructured' && o.payload.sale_ref === s.sale.sale_no);
      expect(out.payload.installments.length).toBe(detail.installments.length);
    });

    it('revokes a sale: reverses the receivable, posts the refund, releases the plot and tells Tri-Pay', async () => {
      const s = await sale(undefined, undefined, 'Revoked Buyer');
      const paid = 40_000_000;            // N400,000
      expect((await pay(s.sale.sale_no, paid)).status).toBe(200);
      const tooMuch = await c.post('sales.manager@triconna.demo', `/sales/${s.sale.id}/requests`, { type: 'revocation', reason: 'Defaulted', refund_kobo: paid + 1 });
      expect(tooMuch.status).toBe(422);
      const refund = 10_000_000;          // N100,000
      const r = await c.post('sales.manager@triconna.demo', `/sales/${s.sale.id}/requests`, { type: 'revocation', reason: 'Defaulted for 6 months', refund_kobo: refund });
      expect(r.status).toBe(201);
      const before = (await c.get('coo@triconna.demo', '/accounting/trial-balance')).body;
      expect((await approve(r.body.approval_id)).status).toBe(201);
      const done = (await c.get('sales.manager@triconna.demo', `/sale-requests/${r.body.id}`)).body;
      expect(done).toMatchObject({ status: 'applied', letter_type: 'revocation', letter_status: 'pending' });
      expect(done.result).toMatchObject({ refund_kobo: refund, outstanding_written_off_kobo: s.sale.price_kobo - paid, plot_released: true });
      expect((await c.get('sales.manager@triconna.demo', `/sales/${s.sale.id}`)).body.status).toBe('revoked');
      const plot = (await c.get('property@triconna.demo', `/plots/${s.plotId}`)).body;
      expect(plot.status).toBe('available');
      expect(plot.history.map((h: any) => h.to_status).slice(-2)).toEqual(['revoked', 'available']);
      const j = await raw(`SELECT j.source_type, sum(l.debit_kobo)::bigint AS d, sum(l.credit_kobo)::bigint AS c FROM journals j JOIN journal_lines l ON l.journal_id = j.id WHERE j.source_id = $1 GROUP BY j.source_type ORDER BY 1`, [r.body.id]);
      expect(j.map((x: any) => [x.source_type, Number(x.d), Number(x.c)])).toEqual([['sale_refund', refund, refund], ['sale_revocation', s.sale.price_kobo - paid, s.sale.price_kobo - paid]]);
      const after = (await c.get('coo@triconna.demo', '/accounting/trial-balance')).body;
      expect(after.balanced).toBe(true);
      expect(after.totals.debit_kobo - before.totals.debit_kobo).toBe(s.sale.price_kobo - paid + refund);
      const out = (await c.get('coo@triconna.demo', '/integrations/outbox')).body.data.find((o: any) => o.topic === 'plot.revoked' && o.payload.sale_ref === s.sale.sale_no);
      expect(out.payload).toMatchObject({ refund_kobo: refund, plot_released: true, paid_kobo: paid });
      expect((await c.get('finance1@triconna.demo', '/notifications')).body.data.some((n: any) => n.type === 'sale_request.refund')).toBe(true);
      // the plot can be sold again
      expect((await sale(undefined, s.plotId, 'Second Owner')).sale.status).toBe('active');
    });

    it('a large refund needs the executive after the Operations Director, and a closed period refuses the postings', async () => {
      const s = await sale(undefined, undefined, 'Big Refund');
      const paid = Math.min(s.sale.price_kobo, 300_000_000);          // up to N3,000,000
      expect((await pay(s.sale.sale_no, paid)).status).toBe(200);
      const r = await c.post('sales.manager@triconna.demo', `/sales/${s.sale.id}/requests`, { type: 'revocation', reason: 'Fraud found', refund_kobo: paid, release_plot: false });
      expect((await approve(r.body.approval_id)).status).toBe(201);
      expect((await c.get('sales.manager@triconna.demo', `/sale-requests/${r.body.id}`)).body.status).toBe('pending');          // waits for the executive
      expect((await approve(r.body.approval_id, 'opsdirector@triconna.demo')).status).toBe(403);
      expect((await approve(r.body.approval_id, 'coo@triconna.demo')).status).toBe(201);
      const plot = (await c.get('property@triconna.demo', `/plots/${s.plotId}`)).body;
      expect(plot.status).toBe('revoked');                                                                                         // kept as Revoked on request

      const s2 = await sale(undefined, undefined, 'Closed Period');
      const r2 = await c.post('sales.manager@triconna.demo', `/sales/${s2.sale.id}/requests`, { type: 'revocation', reason: 'Defaulted', refund_kobo: 0 });
      await c.db.system(`UPDATE accounting_periods SET status = 'closed' WHERE start_date <= current_date AND end_date >= current_date`);
      expect((await approve(r2.body.approval_id)).status).toBe(409);
      expect((await c.get('sales.manager@triconna.demo', `/sales/${s2.sale.id}`)).body.status).toBe('active');
      await c.db.system(`UPDATE accounting_periods SET status = 'open'`);
    });

    it('does not let a sales executive raise requests, and hides other people\'s sales', async () => {
      const s = await sale(undefined, undefined, 'Hidden Sale');
      expect((await c.post('sales1@triconna.demo', `/sales/${s.sale.id}/requests`, { type: 'revocation', reason: 'No right', refund_kobo: 0 })).status).toBe(403);
      const r = await c.post('sales.manager@triconna.demo', `/sales/${s.sale.id}/requests`, { type: 'revocation', reason: 'Defaulted', refund_kobo: 0 });
      expect((await c.get('staff@triconna.demo', `/sale-requests/${r.body.id}`)).status).toBe(403);
      expect((await c.get('sales2@triconna.demo', `/sale-requests/${r.body.id}`)).status).toBe(404);
    });
  });

  describe('CRM: soft delete and call logging', () => {
    it('deletes a lead softly, keeps it for the audit trail and hides it everywhere', async () => {
      const l = (await c.post('sales.manager@triconna.demo', '/leads', { name: 'Delete Me', phone: '08058880001' })).body;
      expect((await c.http.delete(`/leads/${l.id}`).set('authorization', `Bearer ${await c.as('sales1@triconna.demo')}`)).status).toBe(403);
      const del = await c.http.delete(`/leads/${l.id}`).set('authorization', `Bearer ${await c.as('sales.manager@triconna.demo')}`);
      expect(del.status).toBe(200);
      expect((await c.get('sales.manager@triconna.demo', `/leads/${l.id}`)).status).toBe(404);
      expect((await c.get('sales.manager@triconna.demo', '/leads?page_size=200')).body.data.some((x: any) => x.id === l.id)).toBe(false);
      const row = (await raw(`SELECT deleted_at, deleted_by FROM leads WHERE id = $1`, [l.id]))[0];
      expect(row.deleted_at).not.toBeNull();
      expect(await raw(`SELECT 1 FROM audit_log WHERE action = 'lead.deleted' AND entity_id = $1`, [l.id])).toHaveLength(1);
      expect((await c.http.delete(`/leads/${l.id}`).set('authorization', `Bearer ${await c.as('sales.manager@triconna.demo')}`)).status).toBe(404);
      // a deleted lead no longer makes a new one a duplicate
      const again = await c.post('sales.manager@triconna.demo', '/leads', { name: 'Delete Me Again', phone: '08058880001' });
      expect(again.body.is_duplicate).toBe(false);
    });

    it('bulk deletes leads and reports the ones it skipped', async () => {
      const a = (await c.post('sales.manager@triconna.demo', '/leads', { name: 'Bulk A', phone: '08058880011' })).body;
      const b = (await c.post('sales.manager@triconna.demo', '/leads', { name: 'Bulk B', phone: '08058880012' })).body;
      const plot = await freshPlot(c, plotIdx++);
      await c.post('sales.manager@triconna.demo', `/plots/${plot.id}/reserve`, { lead_id: b.id });
      const r = await c.post('sales.manager@triconna.demo', '/leads/bulk-delete', { ids: [a.id, b.id, randomUUID()] });
      expect(r.status).toBe(201);
      expect(r.body.deleted).toBe(1);
      expect(r.body.skipped).toHaveLength(2);
      expect(r.body.skipped.find((x: any) => x.id === b.id).reason).toContain('reservation');
      expect((await c.post('sales1@triconna.demo', '/leads/bulk-delete', { ids: [a.id] })).status).toBe(403);
      expect((await c.post('sales.manager@triconna.demo', '/leads/bulk-delete', { ids: [] })).status).toBe(400);
    });

    it('deletes a client softly, frees the phone number, and refuses while a sale is live', async () => {
      const k = (await c.post('sales.manager@triconna.demo', '/clients', { name: 'Gone Client', phone: '08058880021' })).body;
      expect((await c.http.delete(`/clients/${k.id}`).set('authorization', `Bearer ${await c.as('cx@triconna.demo')}`)).status).toBe(403);
      expect((await c.http.delete(`/clients/${k.id}`).set('authorization', `Bearer ${await c.as('sales.manager@triconna.demo')}`)).status).toBe(200);
      expect((await c.get('sales.manager@triconna.demo', `/clients/${k.id}`)).status).toBe(404);
      expect((await c.get('sales.manager@triconna.demo', '/clients')).body.data.some((x: any) => x.id === k.id)).toBe(false);
      expect((await c.post('sales.manager@triconna.demo', '/clients', { name: 'Same Phone', phone: '08058880021' })).status).toBe(201);
      expect((await c.post('sales.manager@triconna.demo', `/clients/${k.id}/interactions`, { type: 'note', summary: 'ghost' })).status).toBe(404);
      const s = await sale(undefined, undefined, 'Has Sale');
      expect((await c.http.delete(`/clients/${s.client.id}`).set('authorization', `Bearer ${await c.as('sales.manager@triconna.demo')}`)).status).toBe(409);
    });

    it('logs phone calls (with direction, length and result), SMS and WhatsApp as their own kinds', async () => {
      const l = (await c.post('sales1@triconna.demo', '/leads', { name: 'Caller', phone: '08058880031', assigned_to: await me('sales1@triconna.demo') })).body;
      const call = await c.post('sales1@triconna.demo', `/leads/${l.id}/interactions`, { type: 'call', summary: 'Discussed the 6-month plan', direction: 'outbound', duration_min: 12, outcome: 'Answered' });
      expect(call.status).toBe(201);
      expect(call.body).toMatchObject({ type: 'call', direction: 'outbound', duration_min: 12, outcome: 'Answered' });
      expect((await c.post('sales1@triconna.demo', `/leads/${l.id}/interactions`, { type: 'sms', summary: 'Sent the price list' })).status).toBe(201);
      expect((await c.post('sales1@triconna.demo', `/leads/${l.id}/interactions`, { type: 'whatsapp', summary: 'Shared the brochure' })).status).toBe(201);
      expect((await c.post('sales1@triconna.demo', `/leads/${l.id}/interactions`, { type: 'call', summary: 'Bad', direction: 'sideways' })).status).toBe(400);
      const types = (await c.get('sales1@triconna.demo', `/leads/${l.id}`)).body.interactions.map((i: any) => i.type).sort();
      expect(types).toEqual(['call', 'sms', 'whatsapp']);
      const k = (await c.post('sales1@triconna.demo', '/clients', { name: 'Called Client', phone: '08058880032' })).body;
      expect((await c.post('sales1@triconna.demo', `/clients/${k.id}/interactions`, { type: 'call', summary: 'Inbound enquiry', direction: 'inbound', duration_min: 3 })).body.direction).toBe('inbound');
    });
  });

  describe('Tenancy', () => {
    it('keeps plans, layouts, titles, inspections and requests inside the company', async () => {
      const other = (await c.db.system(`INSERT INTO companies (code, name) VALUES ('OTH', 'Other Co') RETURNING id`)).rows[0].id;
      const est = await c.db.runInTenant(other, undefined, async () => {
        const e = await c.db.one(`INSERT INTO estates (company_id, code, name, tripay_estate_ref) VALUES ($1,'OTH1','Other Estate','TP-OTH') RETURNING id`, [other]);
        await c.db.query(`INSERT INTO estate_plans (company_id, estate_id, plan_ref, name, months) VALUES ($1,$2,'O-1','Other plan',3)`, [other, e!.id]);
        return e!.id as string;
      });
      expect((await c.get('property@triconna.demo', `/estates/${est}/plans`)).status).toBe(404);
      expect((await c.get('property@triconna.demo', `/estates/${est}/layout`)).status).toBe(404);
      expect((await estates()).some((e: any) => e.id === est)).toBe(false);
      // a Triconna event cannot touch another company's estate
      expect((await c.webhook('plan.template.synced', { estate_ref: 'TP-OTH', plans: [{ plan_ref: 'X', name: 'X', months: 1 }] })).status).toBe(404);
      expect(await raw(`SELECT 1 FROM estate_plans WHERE estate_id = $1`, [est])).toHaveLength(1);
      const insp = await c.post('property@triconna.demo', '/inspections', { client_id: (await c.post('sales.manager@triconna.demo', '/clients', { name: 'Tenant', phone: '08058880041' })).body.id, estate_id: est, date: day(2), time: '10:00' });
      expect(insp.status).toBe(404);
    });
  });
});
