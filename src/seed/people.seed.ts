import { INestApplication, Injectable, Logger } from '@nestjs/common';
import { deflateSync } from 'node:zlib';
import { cfg } from '../config';
import { DbService } from '../db/db.service';
import { HrService } from '../modules/hr/hr.service';
import { FilesService } from '../platform/files/files.service';
import { NumberingService } from '../platform/numbering.service';

/** Synthetic demo content for the people area: exit access control, Velcrest site works, facility requests and a deleted task. Idempotent. */

const crcTable = (() => { const t: number[] = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t.push(c >>> 0); } return t; })();
const crc32 = (b: Buffer) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
/** A small PNG made from a pixel function (no image library needed). */
function png(w: number, h: number, px: (x: number, y: number) => [number, number, number]): Buffer {
  const chunk = (type: string, data: Buffer) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td)); return Buffer.concat([len, td, crc]); };
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) { raw[y * (w * 3 + 1)] = 0; for (let x = 0; x < w; x++) { const [r, g, b] = px(x, y); const o = y * (w * 3 + 1) + 1 + x * 3; raw[o] = r; raw[o + 1] = g; raw[o + 2] = b; } }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const sitePhoto = (stage: number) => png(320, 200, (x, y) => {
  if (y < 90) return [150 + y / 2, 190 + y / 3, 230];                                                 // sky
  if (y < 100 + stage * 4 && x > 40 + stage * 20 && x < 120 + stage * 30) return [214, 150, 60];      // plant on site
  const bank = y > 150 - stage * 6 && x > 160 && x < 300;                                              // graded strip / road
  return bank ? [120, 112, 100] : [92 + (x % 7), 128 + (y % 5), 70];                                  // soil and grass
});

const day = (back: number) => new Date(Date.now() - back * 864e5).toISOString().slice(0, 10);
const kobo = (n: number) => Math.round(n * 100);

@Injectable()
export class PeopleDemoService {
  constructor(private db: DbService, private hr: HrService, private numbering: NumberingService, private files: FilesService) {}

  /**
   * Demo mode only: fills the people screens the first time they are opened, because the main demo seed does not know about them.
   * The first request to claim the company's marker does the work; others wait for it.
   */
  async ensure(): Promise<void> {
    if (!cfg.demoMode) return;
    const co = this.db.companyId;
    const claim = await this.db.query(`UPDATE companies SET settings = settings || '{"people_demo": true}'::jsonb WHERE id = $1 AND NOT (settings ? 'people_demo')`, [co]);
    if (!claim.rowCount) return;
    const r = await this.db.attempt(() => this.seed());
    if (!r.ok) new Logger('PeopleDemo').warn(`Demo content for the people screens could not be created: ${r.error?.message ?? r.error}`);
  }

  private async uid(email: string): Promise<string | null> { return (await this.db.one(`SELECT id FROM users WHERE email = $1`, [email]))?.id ?? null; }

  /** Runs in the current tenant context. */
  async seed(): Promise<void> {
    const co = this.db.companyId;
    const hrId = await this.uid('hr@triconna.demo'), pmId = await this.uid('pm@triconna.demo'), propId = await this.uid('property@triconna.demo');
    const staffId = await this.uid('staff@triconna.demo'), cxId = await this.uid('cx@triconna.demo'), hodId = await this.uid('hod.sales@triconna.demo');
    if (!hrId || !pmId || !propId) return;      // not the demo company
    if (await this.db.one(`SELECT 1 FROM facility_requests LIMIT 1`)) return;
    const depts = Object.fromEntries((await this.db.rows(`SELECT id, name FROM departments`)).map((d: any) => [d.name, d.id]));

    // ───── HR-08 Exit access control ─────
    const leaver = async (name: string, dept: string, title: string, startYear: number) => (await this.hr.createEmployee({ full_name: name, job_title: title, department_id: depts[dept] ?? null, start_date: `${startYear}-03-01`, phone: '08031112222', grade: 'G3' }, hrId)).id;
    const slip = async (employeeId: string, lastDay: string, status: string, o: { clearance?: string[]; access?: string; completedDaysAgo?: number } = {}) => {
      const no = await this.numbering.next('exit_slip', 'EXS', { pad: 4, date: lastDay });
      const clearance = Object.fromEntries((o.clearance ?? []).map((c) => [c, { by: hrId, at: new Date().toISOString() }]));
      return (await this.db.one(
        `INSERT INTO exit_slips (company_id, slip_no, employee_id, last_day, reason, status, clearance, access, access_revoked_at, access_revoked_by, issued_by, completed_at, completed_by)
         VALUES ($1,$2,$3,$4,'Resignation',$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
        [co, no, employeeId, lastDay, status, JSON.stringify(clearance), o.access ?? 'active', o.access === 'revoked' ? new Date().toISOString() : null, o.access === 'revoked' ? hrId : null, hrId,
          status === 'completed' ? new Date(Date.now() - (o.completedDaysAgo ?? 0) * 864e5).toISOString() : null, status === 'completed' ? hrId : null]))!.id as string;
    };
    const card = (slipId: string, type: string, no: string, status: string) => this.db.query(`INSERT INTO exit_cards (company_id, slip_id, card_type, card_no, status, issued_on, returned_on, received_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [co, slipId, type, no, status, day(400), status === 'issued' ? null : day(3), status === 'issued' ? null : hrId]);
    const all = ['HR', 'IT', 'Finance', 'Line manager'];
    // Completed this month, everything back and access off
    const a = await leaver('Kunle Adebayo', 'Sales', 'Sales Executive', 2023);
    await this.db.query(`UPDATE employees SET status = 'exited', end_date = $2 WHERE id = $1`, [a, day(6)]);
    const sa = await slip(a, day(6), 'completed', { clearance: all, access: 'revoked', completedDaysAgo: 7 });
    await card(sa, 'Access card', 'AC-0412', 'returned'); await card(sa, 'Gate pass', 'GP-0088', 'returned');
    // Completed last month with a card still out
    const b = await leaver('Tunde Bakare', 'Finance', 'Accounts Assistant', 2022);
    await this.db.query(`UPDATE employees SET status = 'exited', end_date = $2 WHERE id = $1`, [b, day(34)]);
    const sb = await slip(b, day(34), 'completed', { clearance: all, access: 'revoked', completedDaysAgo: 33 });
    await card(sb, 'Access card', 'AC-0377', 'issued');
    await this.db.query(`INSERT INTO exit_exceptions (company_id, slip_id, employee_id, who, reason, occurred_on, auto, logged_by) VALUES ($1,$2,$3,'Tunde Bakare','Cards not returned',$4,true,$5)`, [co, sb, b, day(33), hrId]);
    await this.db.query(`INSERT INTO exit_exceptions (company_id, who, reason, occurred_on, status, logged_by, closed_by, closed_at, closing_note) VALUES ($1,'Visitor badge V-12','Badge not signed back in at the gate',$2,'closed',$3,$3,now(),'Found at reception, returned to security')`, [co, day(20), hrId]);
    // In progress: starts the offboarding checklist, so its tasks for HR, IT, Finance and the line manager exist
    const c = await leaver('Ngozi Eze', 'Customer Experience', 'Customer Experience Officer', 2024);
    await this.hr.startExit(c, day(-9), 'Relocating', hrId);
    const sc = await slip(c, day(-9), 'in_progress', { clearance: ['HR'] });
    await card(sc, 'Access card', 'AC-0431', 'issued');

    // ───── OPS-13 Velcrest site works ─────
    const vel = await this.db.one(`SELECT p.id, p.owner_id FROM projects p WHERE p.name = 'Velcrest site works'`);
    const estate = await this.db.one(`SELECT id FROM estates WHERE code = 'VEL'`);
    if (vel && estate) {
      await this.db.query(`UPDATE projects SET linked_type = 'estate_development', linked_id = $2 WHERE id = $1`, [vel.id, estate.id]);
      const contractor = async (name: string, trade: string, value: number, contact: string) => (await this.db.one(
        `INSERT INTO project_contractors (company_id, project_id, name, trade, contact_name, phone, contract_value_kobo, created_by) VALUES ($1,$2,$3,$4,$5,'08029990000',$6,$7) RETURNING id, name`, [co, vel.id, name, trade, contact, kobo(value), pmId]))!;
      const g = await contractor('Greenfield Earthworks Ltd', 'Clearing, grading and earthworks', 18_500_000, 'Emeka Obi');
      const r = await contractor('Roadmaster Construction', 'Access roads and kerbs', 17_000_000, 'Yinka Shodeinde');
      const d = await contractor('AquaFlow Drainage', 'Drainage channels and culverts', 6_400_000, 'Aisha Lawal');
      const cost = (ct: { id: string; name: string }, desc: string, cat: string, amount: number, back: number, ref: string) => this.db.query(
        `INSERT INTO project_costs (company_id, project_id, contractor_id, contractor_name, description, category, amount_kobo, cost_date, reference, recorded_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`, [co, vel.id, ct.id, ct.name, desc, cat, kobo(amount), day(back), ref, pmId]);
      await cost(g, 'Mobilisation and site clearing, phase 2', 'works', 4_200_000, 11, 'INV-GE-0211');
      await cost(g, 'Bush clearing and grubbing, 12 hectares', 'works', 5_800_000, 8, 'INV-GE-0219');
      await cost(g, 'Fuel and equipment hire (two graders)', 'equipment', 1_350_000, 5, 'INV-GE-0224');
      await cost(r, 'Laterite supply and haulage for the access road', 'materials', 7_200_000, 6, 'INV-RM-0098');
      await cost(d, 'Culvert pipes and fittings', 'materials', 2_150_000, 4, 'INV-AF-0031');
      await cost(d, 'Excavation of the north channel', 'labour', 950_000, 2, 'INV-AF-0034');
      for (const [i, cap] of ['Site cleared along the north boundary', 'Grader at work on the access road alignment'].entries()) {
        const f = await this.files.upload({ id: pmId } as any, { originalname: `velcrest-site-${i + 1}.png`, buffer: sitePhoto(i + 1), size: 0 }, 'site-photo');
        await this.files.attach(f.ref, 'project_photo', vel.id, { id: pmId });
        await this.db.query(`INSERT INTO project_photos (company_id, project_id, file_ref, file_name, caption, taken_on, uploaded_by) VALUES ($1,$2,$3,$4,$5,$6,$7)`, [co, vel.id, f.ref, f.name, cap, day(9 - i * 5), pmId]);
      }
    }

    // ───── OPS-15 Facility requests ─────
    const clients = await this.db.rows(`SELECT id FROM clients ORDER BY created_at LIMIT 3`);
    const req = async (o: { property: string; client?: string; category: string; priority: string; description: string; status: string; assignee?: string | null; back: number; cost?: number; done?: string; notes?: string[] }) => {
      const no = await this.numbering.next('facility', 'FM', { pad: 4 });
      const at = new Date(Date.now() - o.back * 864e5).toISOString();
      const f = (await this.db.one(
        `INSERT INTO facility_requests (company_id, request_no, property, client_id, category, priority, description, status, assignee_id, cost_kobo, completion_note, completed_at, completed_by, created_by, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING id`,
        [co, no, o.property, o.client ?? null, o.category, o.priority, o.description, o.status, o.assignee ?? null, kobo(o.cost ?? 0), o.done ?? null, o.done ? at : null, o.done ? o.assignee ?? null : null, cxId ?? hrId, at]))!.id as string;
      const note = (kind: string, body: string, who: string | null) => this.db.query(`INSERT INTO facility_request_notes (company_id, request_id, author_id, kind, body, created_at) VALUES ($1,$2,$3,$4,$5,$6)`, [co, f, who, kind, body, at]);
      await note('status', o.assignee ? 'Logged and assigned' : 'Logged', cxId ?? hrId);
      for (const n of o.notes ?? []) await note('note', n, o.assignee ?? cxId ?? hrId);
      if (o.done) await note('completion', 'Completed: ' + o.done, o.assignee ?? null);
      return f;
    };
    await req({ property: 'Palmgrove Court, Block B, Flat 4', client: clients[0]?.id, category: 'Plumbing', priority: 'high', description: 'Leaking pipe under the kitchen sink; water is reaching the corridor.', status: 'in_progress', assignee: propId, back: 3, notes: ['Plumber booked for tomorrow morning. Tenant will be home.'] });
    await req({ property: 'Palmgrove Court, Block A, common area', category: 'Electrical', priority: 'urgent', description: 'Corridor lights on the second floor are out since last night.', status: 'assigned', assignee: propId, back: 1 });
    await req({ property: 'Lisbon II, Block C, Flat 2', client: clients[1]?.id, category: 'Cleaning', priority: 'low', description: 'Post-handover deep clean requested by the owner before moving in.', status: 'new', back: 0 });
    await req({ property: 'Sky View Residences, Unit 7', client: clients[2]?.id, category: 'Security', priority: 'normal', description: 'Gate access card not working for the resident.', status: 'completed', assignee: propId, back: 12, cost: 15_000, done: 'Card re-programmed at the gate control unit and tested with the resident.' });
    await req({ property: 'Palmgrove Court, perimeter', category: 'Landscaping', priority: 'normal', description: 'Hedge and lawn trimming along the front perimeter, monthly service.', status: 'completed', assignee: propId, back: 20, cost: 85_000, done: 'Trimmed and cleared. Waste taken away by the grounds contractor.' });
    const inProgress = await this.db.one(`SELECT id FROM facility_requests WHERE status = 'in_progress' LIMIT 1`);
    if (inProgress) await this.db.query(`INSERT INTO tasks (company_id, title, description, assignee_id, created_by, due_at, priority, linked_type, linked_id) VALUES ($1,$2,$3,$4,$5,$6,'high','facility',$7)`,
      [co, 'Buy replacement pipe fittings for Palmgrove B4', 'For the plumber visit', propId, propId, new Date(Date.now() + 864e5).toISOString(), inProgress.id]);

    // ───── Tasks: one deleted task, so the recycle bin has something to show ─────
    if (staffId) await this.db.query(`INSERT INTO tasks (company_id, title, assignee_id, created_by, priority, deleted_at, deleted_by) VALUES ($1,'Print old flyers (no longer needed)',$2,$2,'low',now() - interval '2 days',$2)`, [co, staffId]);
    void hodId;
  }
}

/** For the lead: run after seedDemo to add this area's demo content to every company that has the demo users. */
export async function seedPeople(app: INestApplication) {
  const db = app.get(DbService), demo = app.get(PeopleDemoService);
  for (const co of (await db.system(`SELECT id FROM companies`)).rows) {
    await db.runInTenant(co.id, undefined, async () => { await demo.ensure(); });
  }
}
