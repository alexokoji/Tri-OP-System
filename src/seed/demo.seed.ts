import { defaultDeptCode } from '../common/util';
import { INestApplication } from '@nestjs/common';
import { DbService } from '../db/db.service';
import { hashPassword } from '../platform/auth/password';
import { ProvisioningService } from '../platform/admin/provisioning.service';
import { CrmService } from '../modules/crm/crm.service';
import { InventoryService } from '../modules/inventory/inventory.service';
import { FinanceService } from '../modules/finance/finance.service';
import { RealtorsService, ONBOARDING_ITEMS } from '../modules/realtors/realtors.service';
import { AuthService } from '../platform/auth/auth.service';
import { ProjectsService } from '../modules/ops/projects.service';
import { RecurringService } from '../modules/ops/recurring.service';
import { TasksService } from '../modules/ops/tasks.service';
import { TimeService } from '../modules/ops/time.service';
import { CxService } from '../modules/cx/cx.service';
import { PerformanceService } from '../modules/performance/performance.service';
import { ReportingService } from '../modules/reporting/reporting.service';
import { periodContaining } from '../modules/reporting/periods';
import { LearningService } from '../modules/learning/learning.service';
import { AssessmentsService } from '../modules/learning/assessments.service';
import { ChatService } from '../modules/chat/chat.service';
import { HrService } from '../modules/hr/hr.service';
import { LeaveService } from '../modules/hr/leave.service';
import { ApprovalsService } from '../platform/approvals/approvals.service';

export const DEMO_PASSWORD = 'TriOP-Demo-2026!';
export const DEMO_USERS: { email: string; name: string; role: string; dept?: string; manager?: string }[] = [
  { email: 'admin@triconna.demo', name: 'Ada Admin (IT)', role: 'super_admin' },
  { email: 'md@triconna.demo', name: 'Mide Managing Director', role: 'group_executive' },
  { email: 'coo@triconna.demo', name: 'Chidi Chief Operating Officer', role: 'company_executive' },
  { email: 'opsdirector@triconna.demo', name: 'Olu Operations Director', role: 'operations_director' },
  { email: 'finance1@triconna.demo', name: 'Funke Finance', role: 'finance_officer', dept: 'Finance' },
  { email: 'finance2@triconna.demo', name: 'Femi Finance (second officer)', role: 'finance_officer', dept: 'Finance' },
  { email: 'hod.sales@triconna.demo', name: 'Hauwa Head of Sales', role: 'head_of_department', dept: 'Sales' },
  { email: 'sales.manager@triconna.demo', name: 'Samuel Sales Manager', role: 'sales_manager', dept: 'Sales', manager: 'hod.sales@triconna.demo' },
  { email: 'sales1@triconna.demo', name: 'Sade Sales Executive', role: 'sales_executive', dept: 'Sales', manager: 'sales.manager@triconna.demo' },
  { email: 'sales2@triconna.demo', name: 'Segun Sales Executive', role: 'sales_executive', dept: 'Sales', manager: 'sales.manager@triconna.demo' },
  { email: 'pm@triconna.demo', name: 'Peter Project Manager', role: 'project_manager', dept: 'Operations' },
  { email: 'property@triconna.demo', name: 'Peju Property Manager', role: 'property_manager', dept: 'Operations' },
  { email: 'cx@triconna.demo', name: 'Chioma Customer Experience', role: 'customer_experience', dept: 'Customer Experience' },
  { email: 'cxlead@triconna.demo', name: 'Ifeoma Head of Customer Experience', role: 'customer_experience_lead', dept: 'Customer Experience' },
  { email: 'hr@triconna.demo', name: 'Hadiza HR Officer', role: 'hr_officer', dept: 'HR' },
  { email: 'tarp.admin@triconna.demo', name: 'Tola TARP Admin', role: 'tarp_admin', dept: 'Realtors Development' },
  { email: 'rd.manager@triconna.demo', name: 'Rasheed Realtors Development Manager', role: 'realtors_development', dept: 'Realtors Development' },
  { email: 'auditor@triconna.demo', name: 'Audu Auditor (90-day access)', role: 'auditor' },
  { email: 'staff@triconna.demo', name: 'Sola Staff Member', role: 'staff', dept: 'Operations' },
];

const ESTATES: [string, string, string, number][] = [
  ['ACH', 'Achievers Estate', 'Lagos–Ibadan corridor', 4_500_000],
  ['LIS2', 'Lisbon II', 'Epe, Lagos', 6_000_000],
  ['LIS3', 'Lisbon III', 'Epe, Lagos', 6_500_000],
  ['SKY', 'Sky View', 'Ibeju-Lekki, Lagos', 8_000_000],
  ['SWG', 'Swiss Garden', 'Sagamu, Ogun', 3_800_000],
  ['PH1', 'Pearl Haven Phase 1', 'Ogun', 3_000_000],
  ['PH2', 'Pearl Haven Phase 2', 'Ogun', 3_500_000],
  ['VEL', 'Velcrest', 'Lekki, Lagos', 12_000_000],
  ['URB', 'Urban Green', 'Ikorodu, Lagos', 5_000_000],
];

const FIRST = ['Adaeze', 'Bola', 'Chinedu', 'Dayo', 'Ebere', 'Folake', 'Gbenga', 'Halima', 'Ifeanyi', 'Jumoke', 'Kunle', 'Lola', 'Musa', 'Ngozi', 'Obinna', 'Peace', 'Quadri', 'Rita', 'Tunde', 'Uche'];
const LAST = ['Adeyemi', 'Balogun', 'Chukwu', 'Danjuma', 'Eze', 'Fashola', 'Garba', 'Hassan', 'Ibrahim', 'Johnson', 'Kalu', 'Lawal', 'Mohammed', 'Nwosu', 'Okafor', 'Peters', 'Salako', 'Taiwo', 'Udoh', 'Yusuf'];
const SOURCES = ['website', 'instagram', 'facebook', 'referral', 'walk_in', 'whatsapp'];

/** Synthetic demo data only: no real clients, realtors or amounts. */
export async function seedDemo(app: INestApplication) {
  const db = app.get(DbService);
  const existing = (await db.system(`SELECT count(*)::int AS n FROM companies`)).rows[0].n;
  if (existing > 0) return { seeded: false };

  const co = (await db.system(`INSERT INTO companies (code, name) VALUES ('TRC','Triconna Real Estate') RETURNING id`)).rows[0];
  const pw = await hashPassword(DEMO_PASSWORD);
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  const pick = <T,>(a: T[]) => a[Math.floor(rnd() * a.length)];

  await db.runInTenant(co.id, undefined, async () => {
    await app.get(ProvisioningService).provisionCurrentCompany();
    const depts: Record<string, string> = {};
    for (const n of ['Sales', 'Finance', 'HR', 'Operations', 'Realtors Development', 'Customer Experience', 'Marketing']) {
      depts[n] = (await db.one(`INSERT INTO departments (company_id, name, code) VALUES ($1,$2,$3) RETURNING id`, [co.id, n, defaultDeptCode(n)]))!.id;
    }
    const ids: Record<string, string> = {};
    for (const u of DEMO_USERS) {
      const row = await db.one(
        `INSERT INTO users (company_id, email, full_name, password_hash, department_id, line_manager_id, expires_at) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
        [co.id, u.email, u.name, pw, u.dept ? depts[u.dept] : null, u.manager ? ids[u.manager] : null, u.role === 'auditor' ? new Date(Date.now() + 90 * 864e5).toISOString() : null]);
      ids[u.email] = row!.id;
      if (u.email === 'admin@triconna.demo') await db.query(`UPDATE users SET is_root_admin = true WHERE id = $1`, [row!.id]);
      await db.query(`INSERT INTO user_roles (user_id, role_id, company_id) SELECT $1, id, $2 FROM roles WHERE key = $3`, [row!.id, co.id, u.role]);
    }
    for (const [dept, head] of [['Sales', 'hod.sales'], ['Customer Experience', 'cxlead'], ['HR', 'hr'], ['Realtors Development', 'rd.manager'], ['Operations', 'pm'], ['Finance', 'finance1']]) {
      await db.query(`UPDATE departments SET head_user_id = $2 WHERE id = $1`, [depts[dept], ids[`${head}@triconna.demo`]]);
    }

    // Estates and plots
    const plotIds: string[] = [];
    for (const [code, name, loc, base] of ESTATES) {
      const e = await db.one(`INSERT INTO estates (company_id, code, name, location, tripay_estate_ref) VALUES ($1,$2,$3,$4,$5) RETURNING id`, [co.id, code, name, loc, `TP-EST-${code}`]);
      for (const b of ['Block A', 'Block B']) {
        const blk = await db.one(`INSERT INTO phases_blocks (company_id, estate_id, name) VALUES ($1,$2,$3) RETURNING id`, [co.id, e!.id, b]);
        for (let n = 1; n <= 10; n++) {
          const size = pick([450, 500, 600, 648]);
          const p = await db.one(
            `INSERT INTO plots (company_id, estate_id, block_id, plot_number, survey_number, size_sqm, title_type, price_kobo) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
            [co.id, e!.id, blk!.id, `${b.endsWith('A') ? 'A' : 'B'}${n}`, `SV/${code}/${100 + plotIds.length}`, size, pick(['C of O', "Governor's Consent", 'Deed of Assignment']), Math.round((base * size) / 500) * 100]);
          plotIds.push(p!.id);
        }
      }
    }
  });

  const crm = app.get(CrmService), inv = app.get(InventoryService), fin = app.get(FinanceService), approvals = app.get(ApprovalsService);
  const as = <T,>(email: string, fn: () => Promise<T>) => db.runInTenant(co.id, userIdOf(email), fn);
  const userIdOf = (email: string) => idCache[email];
  const idCache: Record<string, string> = {};
  for (const r of (await db.system(`SELECT id, email FROM users WHERE company_id = $1`, [co.id])).rows) idCache[r.email] = r.id;

  // Leads across the pipeline (round-robin assignment between the two executives)
  const leadIds: string[] = [];
  await as('sales.manager@triconna.demo', async () => {
    for (let i = 0; i < 30; i++) {
      const name = `${pick(FIRST)} ${pick(LAST)}`;
      const lead = await crm.capture({
        name, phone: `080${String(10000000 + Math.floor(rnd() * 89999999))}`, email: `lead${i}@example.invalid`,
        source: pick(SOURCES), budget_kobo: pick([3, 5, 8, 12]) * 1_000_000 * 100, property_interest: pick(ESTATES)[1],
      }, userIdOf('sales.manager@triconna.demo'));
      leadIds.push(lead.id);
    }
  });

  // Sales: a few leads converted, with plans and payments
  const available = (await db.runInTenant(co.id, undefined, () => db.rows(`SELECT id FROM plots WHERE status = 'available' ORDER BY plot_number LIMIT 40`))).map((r: any) => r.id);
  const sold: { saleId: string; saleNo: string; owner: string }[] = [];
  for (let i = 0; i < 6; i++) {
    const exec = (await db.runInTenant(co.id, undefined, () => db.one(`SELECT u.email FROM leads l JOIN users u ON u.id = l.assigned_to WHERE l.id = $1`, [leadIds[i]])))!.email;
    await as(exec, async () => {
      const r = await crm.convert(leadIds[i], { plot_id: available[i * 3], plan_ref: 'TP-PLAN-6M', plan_name: '6-month plan', deposit_kobo: 0 }, userIdOf(exec));
      sold.push({ saleId: r.sale.id, saleNo: r.sale.sale_no, owner: exec });
    });
  }
  // Reserve two plots; advance other leads through stages
  await as('sales1@triconna.demo', async () => {
    await inv.reserve(available[30], { lead_id: leadIds[10] }, userIdOf('sales1@triconna.demo'));
    await inv.reserve(available[31], { lead_id: leadIds[11] }, userIdOf('sales1@triconna.demo'));
    await crm.changeStage(leadIds[12], 'contacted', undefined, userIdOf('sales1@triconna.demo'));
    await crm.changeStage(leadIds[13], 'inspection', undefined, userIdOf('sales1@triconna.demo'));
    await crm.changeStage(leadIds[14], 'lost', 'Budget too low', userIdOf('sales1@triconna.demo'));
  });

  // Tri-Pay: plans published; payments confirmed; one plan overdue
  await db.runInTenant(co.id, userIdOf('finance1@triconna.demo'), async () => {
    for (const [i, s] of sold.entries()) {
      const sale = await db.one(`SELECT price_kobo FROM sales WHERE id = $1`, [s.saleId]);
      const months = 6, per = Math.floor(sale!.price_kobo / months);
      const installments = Array.from({ length: months }, (_, k) => ({
        due_date: new Date(Date.now() + ((i < 2 ? -75 : 20) + k * 30) * 864e5).toISOString().slice(0, 10),
        amount_kobo: k === months - 1 ? sale!.price_kobo - per * (months - 1) : per,
      }));
      await fin.publishPlan({ sale_ref: s.saleNo, installments, tripay_ref: `TP-${s.saleNo}` });
      const paidInstallments = i === 0 ? 1 : i === 1 ? 0 : i < 5 ? 2 : 6;
      for (let k = 0; k < paidInstallments; k++) {
        const pay = await fin.recordPending({ payment_id: `TP-PAY-SEED-${i}-${k}`, sale_ref: s.saleNo, amount_kobo: installments[k].amount_kobo, paid_on: new Date().toISOString().slice(0, 10) });
        await fin.confirmPayment(pay.id, { receipt_ref: `RCT-SEED-${i}-${k}` });
      }
    }
    // A payment waiting for Finance confirmation
    await fin.recordPending({ payment_id: 'TP-PAY-SEED-PENDING', sale_ref: sold[2].saleNo, amount_kobo: 250_000_00, proof_url: 'https://example.invalid/proof.jpg' });
    await fin.upsertCommission({ commission_id: 'COM-SEED-1', sale_ref: sold[5].saleNo, realtor_ref: 'TARP-DEMO-001', amount_kobo: 400_000_00 });
  });
  // Requisitions awaiting approval, and an offline payment awaiting a second officer
  await as('hod.sales@triconna.demo', () => fin.createRequisition({ title: 'Site inspection vehicle hire (Q4)', justification: 'Weekend inspections', amount_kobo: 180_000_00, items: [{ description: 'Bus hire, 4 weekends' }] }, { id: userIdOf('hod.sales@triconna.demo'), departmentId: null }));
  await as('sales.manager@triconna.demo', () => fin.createRequisition({ title: 'Billboard refresh: Sky View', amount_kobo: 2_400_000_00, items: [] }, { id: userIdOf('sales.manager@triconna.demo'), departmentId: null }));
  await as('finance1@triconna.demo', () => fin.recordOffline({ sale_id: sold[3].saleId, amount_kobo: 500_000_00, channel: 'bank_lodgement', note: 'Teller 88213' }, { id: userIdOf('finance1@triconna.demo') }));
  await db.runInTenant(co.id, undefined, async () => {
    await fin.runCollections();
  });
  void approvals;

  // HR: employee records linked to the logins, protected pay data, holidays, leave, attendance, an announcement and an expiring document
  const hrs = app.get(HrService), leaves = app.get(LeaveService);
  const empIds: Record<string, string> = {};
  await db.runInTenant(co.id, userIdOf('hr@triconna.demo'), async () => {
    const depts = Object.fromEntries((await db.rows(`SELECT id, name FROM departments`)).map((d: any) => [d.name, d.id]));
    const bossOf: Record<string, string> = { 'coo@triconna.demo': 'md@triconna.demo' };
    const salesChain = new Set(['hod.sales@triconna.demo', 'sales.manager@triconna.demo', 'sales1@triconna.demo', 'sales2@triconna.demo']);
    for (const [i, u] of DEMO_USERS.entries()) {
      const manager = u.manager ?? bossOf[u.email] ?? (['md@triconna.demo', 'admin@triconna.demo'].includes(u.email) ? undefined : salesChain.has(u.email) ? undefined : 'coo@triconna.demo');
      const e = await hrs.createEmployee({
        full_name: u.name.replace(/ \(.*\)/, ''), job_title: u.role.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()), grade: pick(['G3', 'G4', 'G5']),
        department_id: u.dept ? depts[u.dept] : null, line_manager_id: manager ? empIds[manager] : null, user_id: idCache[u.email],
        start_date: `202${3 + (i % 3)}-0${1 + (i % 9)}-15`, phone: `0803${String(1000000 + i * 311)}`, work_location: 'Head office, Lagos',
        emergency_contact: { name: 'Next of kin', phone: '08030000000', relationship: 'Spouse' }, employment_status: 'confirmed',
      }, userIdOf('hr@triconna.demo'));
      empIds[u.email] = e.id;
      if (['sales1', 'sales2', 'finance1', 'staff'].some((k) => u.email.startsWith(k))) {
        await hrs.setSensitive(e.id, { salary_kobo: pick([250, 300, 450, 600]) * 1000 * 100, bank_name: 'Demo Bank', account_number: `00${String(10000000 + i * 4091)}`, id_type: 'NIN', id_number: `1${String(1000000000 + i * 99991)}` }, { id: userIdOf('hr@triconna.demo'), email: 'hr@triconna.demo' } as any);
      }
    }
    const yr = new Date().getUTCFullYear();
    for (const y of [yr, yr + 1]) {
      for (const [md, name] of [['01-01', "New Year's Day"], ['10-01', 'Independence Day'], ['12-25', 'Christmas Day'], ['12-26', 'Boxing Day']]) {
        await db.query(`INSERT INTO holidays (company_id, holiday_date, name) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [co.id, `${y}-${md}`, name]);
      }
    }
    await hrs.addDocument(empIds['staff@triconna.demo'], { doc_type: 'contract', title: 'Employment contract (fixed term)', file_ref: 'demo/contract-staff.pdf', expires_on: new Date(Date.now() + 20 * 864e5).toISOString().slice(0, 10) }, { id: userIdOf('hr@triconna.demo') });
    await hrs.addDocument(empIds['finance1@triconna.demo'], { doc_type: 'certificate', title: 'ICAN certificate', file_ref: 'demo/ican-finance1.pdf' }, { id: userIdOf('hr@triconna.demo') });
    const ann = await hrs.publishAnnouncement({ title: 'Updated code of conduct', body: 'Please read the updated code of conduct and acknowledge it.', requires_ack: true }, userIdOf('hr@triconna.demo'));
    await db.query(`INSERT INTO announcement_reads (announcement_id, user_id, company_id, read_at, acknowledged_at) VALUES ($1,$2,$3,now(),now())`, [ann.id, userIdOf('coo@triconna.demo'), co.id]);
    // Attendance for the last 10 working days
    const people = ['sales1', 'sales2', 'finance1', 'finance2', 'staff', 'property', 'cx', 'hod.sales'];
    for (let back = 1; back <= 14; back++) {
      const d = new Date(Date.now() - back * 864e5), dow = d.getUTCDay();
      if (dow === 0 || dow === 6) continue;
      const date = d.toISOString().slice(0, 10);
      for (const p of people) {
        if (rnd() < 0.08) continue;                                                     // absent
        const minutes = 7 * 60 + 50 + Math.floor(rnd() * 80);                          // 07:50 – 09:10 local
        const inAt = new Date(`${date}T00:00:00Z`).getTime() + (minutes - 60) * 60000;
        const late = Math.max(0, minutes - (8 * 60 + 30));
        const email = `${p}@triconna.demo`;
        await db.query(
          `INSERT INTO attendance_entries (company_id, employee_id, user_id, work_date, clock_in, clock_out, mode, verified, verification, late_minutes, flags)
           VALUES ($1,$2,$3,$4,$5,$6,'office',true,'network',$7,$8)`,
          [co.id, empIds[email], idCache[email], date, new Date(inAt).toISOString(), new Date(inAt + 9 * 3600e3).toISOString(), late, late > 0 ? ['late'] : []]);
      }
    }
  });
  // Leave: one approved (for the calendar) and one waiting for the line manager
  const nextMonday = (() => { const d = new Date(); d.setUTCDate(d.getUTCDate() + ((8 - d.getUTCDay()) % 7 || 7) + 7); return d; })();
  const iso = (d: Date, plus = 0) => new Date(d.getTime() + plus * 864e5).toISOString().slice(0, 10);
  await as('sales1@triconna.demo', () => leaves.request({ id: idCache['sales1@triconna.demo'], roles: [], perms: {}, teamIds: [], companyId: co.id } as any, { leave_type: 'annual', start_date: iso(nextMonday), end_date: iso(nextMonday, 2), reason: 'Family event' }));
  await as('hr@triconna.demo', async () => {
    const lt = await db.one(`SELECT id FROM leave_types WHERE key = 'annual'`);
    await db.query(`INSERT INTO leave_requests (company_id, employee_id, leave_type_id, start_date, end_date, days, status) VALUES ($1,$2,$3,$4,$5,3,'approved')`, [co.id, empIds['sales2@triconna.demo'], lt!.id, iso(nextMonday, 7), iso(nextMonday, 9)]);
  });
  await db.runInTenant(co.id, userIdOf('hr@triconna.demo'), async () => { await hrs.startChecklist(empIds['staff@triconna.demo'], 'onboarding', userIdOf('hr@triconna.demo')); });

  // Projects and tasks: a template, a site-works project from it with progress and an issue, a daily recurring check, time logged, a personal to-do
  const authSvc = app.get(AuthService), projectsSvc = app.get(ProjectsService), tasksSvc = app.get(TasksService), recurringSvc = app.get(RecurringService), timeSvc = app.get(TimeService);
  const au: Record<string, any> = {};
  for (const e of ['pm@triconna.demo', 'sales1@triconna.demo', 'sales.manager@triconna.demo', 'property@triconna.demo']) au[e] = await authSvc.loadUser(idCache[e], co.id);
  await as('pm@triconna.demo', async () => {
    const pm = au['pm@triconna.demo'];
    const tpl = await projectsSvc.createTemplate({ name: 'Estate site works', description: 'Clearing, roads and drainage for a new estate phase', structure: {
      milestones: [{ name: 'Mobilisation', offset_days: 7 }, { name: 'Clearing and grading', offset_days: 18 }, { name: 'Roads and drainage', offset_days: 40 }, { name: 'Handover', offset_days: 49 }],
      tasks: [
        { title: 'Site survey and boundary pegging', milestone: 'Mobilisation', offset_days: 0, duration_days: 5, priority: 'high', estimated_minutes: 960, checklist: ['Confirm survey plan', 'Peg corners', 'Photograph pegs'] },
        { title: 'Appoint contractor', milestone: 'Mobilisation', offset_days: 5, duration_days: 3, depends_on: [0], estimated_minutes: 480 },
        { title: 'Clear and grade the land', milestone: 'Clearing and grading', offset_days: 8, duration_days: 10, depends_on: [1], estimated_minutes: 2400 },
        { title: 'Lay access roads', milestone: 'Roads and drainage', offset_days: 18, duration_days: 14, depends_on: [2], estimated_minutes: 3600 },
        { title: 'Install drainage', milestone: 'Roads and drainage', offset_days: 18, duration_days: 12, depends_on: [2], estimated_minutes: 2400 },
        { title: 'Final inspection and handover', milestone: 'Handover', offset_days: 44, duration_days: 5, priority: 'high', depends_on: [3, 4], estimated_minutes: 480 },
      ] } }, pm);
    const start = new Date(Date.now() - 12 * 864e5).toISOString().slice(0, 10);
    const proj = await projectsSvc.create({ name: 'Velcrest site works', description: 'Phase 2 clearing, access roads and drainage', template_id: tpl.id, start_date: start,
      due_date: new Date(Date.now() + 40 * 864e5).toISOString().slice(0, 10), member_ids: [idCache['property@triconna.demo'], idCache['sales.manager@triconna.demo']], budget_kobo: 45_000_000_00, enforce_dependencies: true }, pm);
    const ts = await db.rows(`SELECT id, title FROM tasks WHERE project_id = $1 ORDER BY sort_order`, [proj.id]);
    await db.query(`UPDATE tasks SET assignee_id = $2 WHERE id = $1`, [ts[0].id, idCache['property@triconna.demo']]);
    await tasksSvc.update(ts[0].id, { status: 'done' }, pm);
    await tasksSvc.update(ts[1].id, { status: 'done' }, pm);
    await tasksSvc.update(ts[2].id, { status: 'in_progress' }, pm);
    await tasksSvc.comment(ts[2].id, 'Contractor has mobilised. @property please confirm access to the north gate.', undefined, pm);
    await projectsSvc.comment(proj.id, 'Kick-off done. Weekly site review on Fridays at 10:00.', undefined, pm);
    await projectsSvc.createIssue(proj.id, { title: 'Access road crosses a drainage channel not on the survey plan', severity: 'high', description: 'Found during grading' }, pm);
    await db.query(`UPDATE tasks SET due_at = now() - interval '2 days' WHERE id = $1`, [ts[2].id]);                      // behind schedule
    await timeSvc.log(au['property@triconna.demo'], { task_id: ts[0].id, minutes: 480, note: 'Boundary pegging, day 1' });
    await recurringSvc.create({ title: 'Daily site check: Velcrest', assignee_id: idCache['property@triconna.demo'], project_id: proj.id, recurrence: { freq: 'daily', weekdays: [1, 2, 3, 4, 5], time: '07:30' }, due_after_hours: 10, checklist: ['Security on duty', 'Fence intact', 'Contractor attendance logged'] }, pm);
    await recurringSvc.create({ title: 'Month-end close checklist', recurrence: { freq: 'monthly', day_of_month: 'last', time: '09:00' }, due_after_hours: 72, checklist: ['Confirm all payments', 'Reconcile bank', 'Lock the period'] }, pm);
  });
  await as('sales1@triconna.demo', async () => {
    const s1 = au['sales1@triconna.demo'];
    await tasksSvc.create({ title: 'Prepare Saturday inspection list', due_at: new Date(Date.now() + 2 * 864e5).toISOString(), priority: 'high' }, s1);
    await tasksSvc.create({ title: 'Call back clients from the weekend leads', due_at: new Date(Date.now() + 864e5).toISOString() }, s1);
  });

  // Realtor network: campaigns, registrations from each source, partial onboarding, a few Associates, an event
  const rs = app.get(RealtorsService);
  const rd = 'rd.manager@triconna.demo', tarp = 'tarp.admin@triconna.demo';
  let consultantSlug = '', brandSlug = '';
  await as(rd, async () => {
    consultantSlug = (await rs.createCampaign({ kind: 'consultant', name: 'Instagram recruitment (Zara Media)', consultant_name: 'Zara Media', consultant_contact: 'zara@example.invalid', platform: 'Instagram', budget_kobo: 300_000_00 }, userIdOf(rd))).slug;
    brandSlug = (await rs.createCampaign({ kind: 'brand', name: 'Radio spot Q4', platform: 'Radio', budget_kobo: 500_000_00 }, userIdOf(rd))).slug;
  });
  const realtorIds: string[] = [];
  await as(tarp, async () => {
    const mk = async (i: number, extra: object) => {
      const r = await rs.register({ name: `${pick(FIRST)} ${pick(LAST)}`, phone: `081${String(20000000 + i * 137)}`, email: `realtor${i}@example.invalid`, onboarding_batch: i < 12 ? '2026-10-A' : '2026-11-A', ...extra }, userIdOf(tarp));
      realtorIds.push(r.id);
      return r.id;
    };
    for (let i = 0; i < 6; i++) await mk(i, {});                                            // organic
    for (let i = 6; i < 11; i++) await mk(i, { campaign_slug: consultantSlug });            // consultant campaign
    for (let i = 11; i < 14; i++) await mk(i, { campaign_slug: brandSlug });                // Triconna ads
    for (let i = 14; i < 17; i++) await mk(i, { walk_in: true });                           // walk-ins
    // Onboarding progress: 0..9 items ticked
    for (const [i, id] of realtorIds.entries()) {
      const n = [0, 1, 2, 4, 6, 9][i % 6];
      for (const item of ONBOARDING_ITEMS.slice(0, n)) await rs.setItem(id, item.key, true, {}, userIdOf(tarp));
    }
  });
  // Complete the checklist for three realtors, induct them, and let Tri-Pay create their Associate accounts
  await as(tarp, async () => {
    const complete = realtorIds.filter((_, i) => i % 6 === 5).slice(0, 3);
    for (const [k, id] of complete.entries()) {
      await rs.induct(id, userIdOf(tarp));
      await db.query(`UPDATE realtors SET referral_code = $2 WHERE id = $1`, [id, `TARP${100 + k}`]);        // a memorable demo code in place of the generated one
      await rs.onAssociateCreated({ realtor_ref: id, tripay_realtor_ref: `TP-RLT-${100 + k}`, referral_code: `TARP${100 + k}` });
    }
    // A referral from the first Associate
    await rs.register({ name: 'Ngozi Referred', phone: '08122223333', referral_code: 'TARP100' }, userIdOf(tarp));
    await rs.createEvent({ kind: 'onboarding_session', title: 'Onboarding session: Batch 2026-11-A', starts_at: new Date(Date.now() + 5 * 864e5).toISOString(), location: 'Head office, Lagos', batch: '2026-11-A' }, userIdOf(tarp));
    await rs.createEvent({ kind: 'site_tour', title: 'Site tour: Sky View', starts_at: new Date(Date.now() + 12 * 864e5).toISOString(), location: 'Sky View, Ibeju-Lekki', batch: '2026-10-A' }, userIdOf(tarp));
  });

  // Customer experience: tickets across channels and priorities, one breached, one resolved with a satisfaction score
  const cxs = app.get(CxService);
  let csatTicket = '';
  await as('cx@triconna.demo', async () => {
    const cxUser = { id: userIdOf('cx@triconna.demo') };
    const mk = (i: Parameters<CxService['create']>[0]) => cxs.create(i, cxUser);
    const clientOf = async (saleNo: string) => (await db.one(`SELECT id, client_id, plot_id FROM sales WHERE sale_no = $1`, [saleNo]))!;
    const s0 = await clientOf(sold[0].saleNo), s1 = await clientOf(sold[1].saleNo), s2 = await clientOf(sold[2].saleNo);
    const t1 = await mk({ channel: 'phone', subject: 'Receipt not received for last payment', category: 'payment', sale_id: s0.id, description: 'Client says the transfer was confirmed but no receipt arrived.' });
    const t2 = await mk({ channel: 'walk_in', subject: 'Wants to book a site inspection', category: 'site', sale_id: s1.id, priority: 'normal' });
    const t3 = await mk({ channel: 'email', subject: 'Allocation letter still outstanding', category: 'allocation', sale_id: s2.id, requester_email: 'client@example.invalid' });
    const t4 = await mk({ channel: 'phone', subject: 'Boundary dispute with neighbouring plot', category: 'complaint', priority: 'urgent', requester_name: 'Prospective client', requester_phone: '08077770000' });
    const t5 = await mk({ channel: 'email', subject: 'Which estates have 600sqm plots?', category: 'enquiry', requester_email: 'enquirer@example.invalid', requester_name: 'Enquirer' });
    const asAgent = { id: cxUser.id, fullName: 'Chioma Customer Experience', perms: { cx: { view: 'company', edit: 'company' } }, teamIds: [cxUser.id], companyId: co.id, roles: ['customer_experience'] } as any;
    await cxs.reply(t1.id, { body: 'We have asked Finance to reissue the receipt today.', kind: 'reply' }, asAgent);
    await cxs.changeStatus(t2.id, 'waiting_client', 'Waiting for the client to choose a date', asAgent);
    await cxs.reply(t3.id, { body: 'Documents are being prepared; you will hear from us this week.', kind: 'reply' }, asAgent);
    await cxs.changeStatus(t3.id, 'resolved', 'Allocation letter issued and emailed', asAgent);
    await cxs.changeStatus(t3.id, 'closed', 'Confirmed by the client', asAgent);
    csatTicket = t3.id;
    // Make the urgent complaint look overdue so the escalation shows
    await db.query(`UPDATE tickets SET created_at = now() - interval '2 days', first_response_due_at = now() - interval '47 hours', resolution_due_at = now() - interval '44 hours' WHERE id = $1`, [t4.id]);
    void t5;
  });
  await db.system(`UPDATE csat_responses SET score = 5, comment = 'Quick and helpful', responded_at = now() WHERE ticket_id = $1`, [csatTicket]);
  await db.runInTenant(co.id, undefined, async () => { await cxs.runJobs(); });

  // Performance: monthly targets for the sales team, one manual actual, then a forced alert pass
  const perf = app.get(PerformanceService);
  const month = new Date().toISOString().slice(0, 7);
  await db.runInTenant(co.id, userIdOf('hr@triconna.demo'), async () => {
    const kpi = async (key: string) => (await db.one(`SELECT id FROM kpi_definitions WHERE key = $1`, [key]))!.id;
    const target = (k: string, col: 'user_id' | 'department_id', id: string, v: number) =>
      db.query(`INSERT INTO kpi_targets (company_id, kpi_id, ${col}, period, target_value, set_by) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`, [co.id, k, id, month, v, userIdOf('hr@triconna.demo')]);
    const sv = await kpi('sales_value'), sc = await kpi('sales_count');
    for (const [email, value, count] of [['sales1', 600_000_000, 4], ['sales2', 450_000_000, 3], ['sales.manager', 200_000_000, 1]] as const) {
      await target(sv, 'user_id', userIdOf(`${email}@triconna.demo`), value);
      await target(sc, 'user_id', userIdOf(`${email}@triconna.demo`), count);
    }
    const sales = await db.one(`SELECT department_id FROM users WHERE id = $1`, [userIdOf('sales1@triconna.demo')]);
    if (sales?.department_id) await target(sv, 'department_id', sales.department_id, 1_500_000_000);
    await db.query(`INSERT INTO kpi_manual_actuals (company_id, kpi_id, user_id, period, value, note, entered_by) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING`,
      [co.id, await kpi('training_completion'), userIdOf('sales1@triconna.demo'), month, 60, 'Completed 3 of 5 modules', userIdOf('hr@triconna.demo')]);
  });
  await db.runInTenant(co.id, undefined, async () => { await perf.runAlerts(true); });

  // Departmental reports: the last two weeks' obligations, with a mix of on-time, accepted, returned and still-outstanding
  const rep = app.get(ReportingService);
  const daysAgo = (n: number) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);
  await db.runInTenant(co.id, undefined, async () => { await rep.ensureObligations(daysAgo(14)); await rep.ensureObligations(daysAgo(7)); await rep.ensureObligations(); });
  const week = (n: number) => periodContaining('weekly', daysAgo(n)).key;
  const report = async (email: string, period: string) => (await db.one(`SELECT s.id FROM report_submissions s JOIN users u ON u.id = s.submitter_id JOIN report_templates t ON t.id = s.template_id WHERE u.email = $1 AND t.key = 'weekly_department' AND s.period_key = $2`, [email, period]))!.id as string;
  const who = (email: string) => ({ id: userIdOf(email), fullName: DEMO_USERS.find((u) => u.email === email)!.name }) as any;
  const body = (what: string) => ({ achievements: `${what}: targets met on site visits and follow-ups.`, next_week: 'Continue the pipeline review and close open items.', challenges: 'None this week.', declaration: true });
  await as('hod.sales@triconna.demo', async () => {
    const id = await report('hod.sales@triconna.demo', week(14));
    await rep.submit(who('hod.sales@triconna.demo'), id, { ...body('Sales'), followups: [{ item: 'Finalise Q4 campaign brief', status: 'in_progress', comment: 'Waiting on design' }] });
    await db.query(`UPDATE report_submissions SET late = false WHERE id = $1`, [id]);
  });
  await as('coo@triconna.demo', async () => { await rep.review(who('coo@triconna.demo'), await report('hod.sales@triconna.demo', week(14)), 'accept', 'Thank you.'); });
  await as('cxlead@triconna.demo', async () => { await rep.submit(who('cxlead@triconna.demo'), await report('cxlead@triconna.demo', week(7)), body('Customer Experience')); });
  await as('hr@triconna.demo', async () => { await rep.save(who('hr@triconna.demo'), await report('hr@triconna.demo', week(7)), { achievements: 'Onboarding checklist completed for two joiners.' }); });
  await db.runInTenant(co.id, undefined, async () => { await rep.runJobs(); });

  // Learning & development: a live quarterly programme with a held session, work set and marked, and a timed assessment taken
  const lnd = app.get(LearningService), tests = app.get(AssessmentsService);
  const lu: Record<string, any> = {};
  for (const e of ['hr@triconna.demo', 'sales1@triconna.demo', 'sales2@triconna.demo']) lu[e] = await authSvc.loadUser(idCache[e], co.id);
  const quarter = `${new Date().getUTCFullYear()}-Q${Math.floor(new Date().getUTCMonth() / 3) + 1}`;
  const inDays = (n: number, h = 9) => { const d = new Date(Date.now() + n * 864e5); d.setUTCHours(h, 0, 0, 0); return d.toISOString(); };
  const ids: Record<string, string> = {};
  await as('hr@triconna.demo', async () => {
    const hr = lu['hr@triconna.demo'];
    const prog = await lnd.createProgramme({ title: 'Client Excellence', theme: 'Serving clients from first call to handover', quarter, description: 'This quarter\'s company-wide learning programme.' }, hr);
    await lnd.setProgrammeStatus(prog.id, 'active', hr);
    ids.programme = prog.id;
    const held = await lnd.createSession(prog.id, { title: 'Client communication workshop', starts_at: inDays(-7), ends_at: inDays(-7, 11), location: 'Head office, training room', facilitator_id: idCache['hr@triconna.demo'] }, hr);
    await lnd.createSession(prog.id, { title: 'Handling difficult conversations', starts_at: inDays(5), ends_at: inDays(5, 11), location: 'Head office, training room', facilitator_name: 'External trainer (invited)' }, hr);
    const everyone = await db.rows(`SELECT user_id FROM lnd_participants WHERE session_id = $1`, [held.id]);
    await lnd.markAttendance(hr, held.id, everyone.map((r: any) => ({
      user_id: r.user_id, status: r.user_id === idCache['sales2@triconna.demo'] ? 'late' : r.user_id === idCache['staff@triconna.demo'] ? 'absent' : 'present' })));
    await lnd.addMaterial(prog.id, { title: 'Handbook: the Triconna client journey', kind: 'document', url: 'https://example.invalid/handbook/client-journey', required: true }, hr);
    await lnd.addMaterial(prog.id, { title: 'Video: active listening', kind: 'video', url: 'https://example.invalid/video/active-listening' }, hr);
    const a1 = await lnd.createAssignment(prog.id, { title: 'Write up a client complaint you resolved', instructions: 'One page: what happened, what you did, what you would do differently.', due_at: inDays(7) }, hr);
    const a2 = await lnd.createAssignment(prog.id, { title: 'Role-play reflection', due_at: inDays(-2), weight: 2 }, hr);
    ids.a1 = a1.id; ids.a2 = a2.id;
    const bank = await tests.createBank({ title: 'Client service basics' }, hr);
    const mc = (n: number, prompt: string, right: string) => ({ kind: 'mcq' as const, prompt, options: [{ key: 'a', text: 'Option A' }, { key: 'b', text: 'Option B' }, { key: 'c', text: 'Option C' }], correct: [right], points: 2, explanation: `Question ${n}` });
    await tests.addQuestions(bank.id, [
      mc(1, 'How soon should a client enquiry be acknowledged?', 'a'), mc(2, 'Who owns a client complaint until it is closed?', 'b'), mc(3, 'What do you do first when a client is angry?', 'c'), mc(4, 'Where is every client interaction recorded?', 'a'),
      { kind: 'multi', prompt: 'Which of these belong in a good follow-up message?', options: [{ key: 'a', text: 'What was agreed' }, { key: 'b', text: 'An apology for everything' }, { key: 'c', text: 'The next step and date' }], correct: ['a', 'c'], points: 3 },
      { kind: 'short', prompt: 'In two sentences, describe how you would calm an upset client.', points: 5 },
    ]);
    const asm = await tests.create(prog.id, { bank_id: bank.id, title: 'Client service check', question_count: 6, duration_minutes: 20, max_attempts: 2, closes_at: inDays(10), weight: 2 }, hr);
    await tests.setStatus(asm.id, 'published', hr);
    ids.assessment = asm.id;
  });
  await as('sales1@triconna.demo', async () => {
    const u = lu['sales1@triconna.demo'];
    await lnd.submit(u, ids.a2, { content: 'I practised de-escalation with a colleague; it worked best when I paused first.' });
    const mats = await db.rows(`SELECT id FROM lnd_materials WHERE required`);
    for (const m of mats) await lnd.setMaterialDone(u, m.id, true);
    const att = await tests.start(u, ids.assessment) as any;
    const key = (await db.one(`SELECT questions FROM lnd_attempts WHERE id = $1`, [att.id]))!.questions as any[];
    await tests.submit(u, att.id, Object.fromEntries(key.map((q) => [q.id, q.kind === 'short' ? 'Listen without interrupting, acknowledge the problem, and agree one next step.' : q.correct.length > 1 ? q.correct : q.correct[0]])));
  });
  await as('sales2@triconna.demo', async () => {
    const u = lu['sales2@triconna.demo'];
    await lnd.submit(u, ids.a2, { url: 'https://example.invalid/sales2/reflection' });
    const att = await tests.start(u, ids.assessment) as any;
    const key = (await db.one(`SELECT questions FROM lnd_attempts WHERE id = $1`, [att.id]))!.questions as any[];
    await tests.submit(u, att.id, Object.fromEntries(key.map((q, i) => [q.id, i % 2 ? (q.kind === 'short' ? 'Apologise.' : q.correct) : (q.kind === 'short' ? 'Be calm.' : q.options.find((o: any) => !q.correct.includes(o.key)).key)])));
  });
  await as('hr@triconna.demo', async () => {
    const hr = lu['hr@triconna.demo'];
    const subs = await db.rows(`SELECT id, user_id FROM lnd_submissions WHERE assignment_id = $1`, [ids.a2]);
    for (const sub of subs) if (sub.user_id === idCache['sales1@triconna.demo']) await lnd.gradeSubmission(hr, sub.id, { score: 85, feedback: 'Thoughtful. Next time, say what you would change.' });
    for (const q of await tests.gradingQueue()) {
      if (q.person.startsWith('Sade')) await tests.grade(hr, q.id, Object.fromEntries(q.to_mark.map((m: any) => [m.question_id, m.points - 1])));
    }
  });

  // Team chat: standing channels filled from the org chart, an announcement, a thread, a direct message, a shared task
  const chat = app.get(ChatService);
  const cu: Record<string, any> = {};
  for (const e of ['coo@triconna.demo', 'hod.sales@triconna.demo', 'sales1@triconna.demo', 'sales2@triconna.demo', 'sales.manager@triconna.demo']) cu[e] = await authSvc.loadUser(idCache[e], co.id);
  await db.runInTenant(co.id, undefined, async () => { await chat.syncMemberships(); });
  const chans: Record<string, string> = {};
  await as('coo@triconna.demo', async () => {
    for (const c of await chat.listChannels(cu['coo@triconna.demo'])) chans[c.name] = c.id;
    const m = await chat.post(cu['coo@triconna.demo'], chans['announcements'], { body: 'Welcome to Tri-OP. Please keep chat to work matters and use threads for replies.' });
    await chat.pin(cu['coo@triconna.demo'], m.id, true);
  });
  await as('sales.manager@triconna.demo', async () => {
    const mgr = cu['sales.manager@triconna.demo'];
    const sales = (await chat.listChannels(mgr)).find((c: any) => c.name === 'Sales team')!;
    chans['Sales team'] = sales.id;
    const root = await chat.post(mgr, sales.id, { body: 'Site inspection for Sky View is on Saturday. @sales1 @sales2 please confirm who is driving.' });
    await chat.react(mgr, root.id, '👍', true);
    const t = (await db.one(`SELECT id FROM tasks WHERE title ILIKE 'Site survey%' LIMIT 1`));
    if (t) await chat.post(mgr, sales.id, { body: 'The survey task for reference.', link: { entity_type: 'task', entity_id: t.id } }).catch(() => undefined);
    ids.chatRoot = root.id;
  });
  await as('sales1@triconna.demo', async () => {
    await chat.post(cu['sales1@triconna.demo'], chans['Sales team'], { body: 'I can drive. Leaving at 7am from the office.', parent_id: ids.chatRoot });
    const dm = await chat.openConversation(cu['sales1@triconna.demo'], [idCache['sales2@triconna.demo']]);
    await chat.post(cu['sales1@triconna.demo'], dm.id, { body: 'Can you cover my follow-ups on Friday?' });
  });
  // Scorecards now include training, so check for alerts again once everything is in
  await db.runInTenant(co.id, undefined, async () => { await perf.runAlerts(true); });
  return { seeded: true, company_id: co.id };
}
