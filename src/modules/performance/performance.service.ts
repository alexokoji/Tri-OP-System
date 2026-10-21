import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { DbService } from '../../db/db.service';
import { AuditService } from '../../platform/audit/audit.service';
import { AuthUser } from '../../platform/auth/auth.types';
import { NotificationsService } from '../../platform/notifications/notifications.service';
import { PolicyService } from '../../platform/rbac/policy.service';
import { AppraisalsService } from './appraisals.service';
import { Components, PROVIDERS } from './providers';
import { finish, judge, overall, Period, parsePeriod, Status } from './scoring';

export interface CardItem {
  kpi_id: string; key: string; name: string; unit: string; direction: string; kind: string; weight: number; manual: boolean;
  target: number | null; target_source: 'user' | 'role_default' | null; actual: number | null; expected: number | null; achievement_pct: number | null; status: Status;
  _num?: number; _den?: number | null; _manual?: number | null; _provider?: string | null;
}
export interface Card { user_id: string; items: CardItem[]; overall: ReturnType<typeof overall> }

const ADDITIVE = new Set(['count', 'kobo', 'minutes', 'hours']);
const strip = ({ _num, _den, _manual, _provider, ...rest }: CardItem) => rest;
const isoWeekStart = (d = new Date()) => { const x = new Date(d); x.setUTCDate(x.getUTCDate() - ((x.getUTCDay() + 6) % 7)); return x.toISOString().slice(0, 10); };

/** KPI library, targets, scorecards and alerts. Actuals come from the other modules; nothing here re-enters their data. */
@Injectable()
export class PerformanceService {
  constructor(private db: DbService, private audit: AuditService, private notifications: NotificationsService, private policy: PolicyService, private appraisals: AppraisalsService) {}

  period(key?: string): Period {
    try { return parsePeriod(key); } catch { throw new BadRequestException('period must be YYYY-MM (a month) or YYYY-Qn (a quarter)'); }
  }

  // ───────── Who may be seen or changed ─────────

  /** Active users inside the caller's data scope for an action. */
  async usersInScope(user: AuthUser, action: string, extra?: { departmentId?: string }): Promise<{ id: string; full_name: string; department_id: string | null; department: string | null }[]> {
    const scope = this.policy.require(user, 'performance', action);
    const sc = this.policy.scopeSql(user, scope, 'u.id', 1);
    const p = [...sc.params]; let dept = '';
    if (extra?.departmentId) { p.push(extra.departmentId); dept = ` AND u.department_id = $${p.length}`; }
    return this.db.rows(`SELECT u.id, u.full_name, u.department_id, d.name AS department FROM users u LEFT JOIN departments d ON d.id = u.department_id WHERE u.status = 'active' AND ${sc.sql}${dept} ORDER BY u.full_name`, p);
  }

  async assertCan(user: AuthUser, action: string, targetUserId: string) {
    if (!(await this.usersInScope(user, action)).some((u) => u.id === targetUserId)) throw new ForbiddenException(`You cannot ${action === 'view' ? 'see' : 'change'} that person's performance data`);
  }

  // ───────── Scorecards ─────────

  /** Builds scorecards for many people at once: each data source is queried once for everyone. */
  async scorecards(userIds: string[], p: Period): Promise<Map<string, Card>> {
    const out = new Map<string, Card>();
    if (!userIds.length) return out;
    const [defs, assigns, roles, targets, manuals] = await Promise.all([
      this.db.rows(`SELECT * FROM kpi_definitions WHERE active`),
      this.db.rows(`SELECT * FROM kpi_assignments`),
      this.db.rows(`SELECT ur.user_id, r.key FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = ANY($1::uuid[])`, [userIds]),
      this.db.rows(`SELECT kpi_id, user_id, target_value FROM kpi_targets WHERE period = $1 AND user_id = ANY($2::uuid[])`, [p.key, userIds]),
      this.db.rows(`SELECT kpi_id, user_id, value FROM kpi_manual_actuals WHERE period = $1 AND user_id = ANY($2::uuid[])`, [p.key, userIds]),
    ]);
    const defById = new Map(defs.map((d: any) => [d.id, d]));
    const needed = new Set<string>();
    const plan = new Map<string, Map<string, { weight: number; def_target: number | null }>>();      // user -> kpi -> weight, default target
    for (const uid of userIds) {
      const mine = new Set([...roles.filter((r: any) => r.user_id === uid).map((r: any) => r.key), '*']);
      const m = new Map<string, { weight: number; def_target: number | null }>();
      for (const a of assigns.filter((x: any) => mine.has(x.role_key) && defById.has(x.kpi_id))) {
        const cur = m.get(a.kpi_id);
        const target = a.default_target === null ? null : Number(a.default_target);
        m.set(a.kpi_id, { weight: Math.max(cur?.weight ?? 0, a.weight), def_target: cur?.def_target == null ? target : target == null ? cur.def_target : a.role_key === '*' ? cur.def_target : target });
      }
      for (const t of targets.filter((x: any) => x.user_id === uid && defById.has(x.kpi_id))) if (!m.has(t.kpi_id)) m.set(t.kpi_id, { weight: 1, def_target: null });
      plan.set(uid, m);
      for (const k of m.keys()) { const pr = (defById.get(k) as any).provider; if (pr && PROVIDERS[pr]) needed.add(pr); }
    }
    const comps = new Map<string, Components>();
    for (const pr of needed) comps.set(pr, await PROVIDERS[pr].run(this.db, userIds, p.from, p.to));

    for (const uid of userIds) {
      const items: CardItem[] = [];
      for (const [kpiId, meta] of plan.get(uid)!) {
        const d: any = defById.get(kpiId);
        const t = targets.find((x: any) => x.user_id === uid && x.kpi_id === kpiId);
        const target = t ? Number(t.target_value) : meta.def_target;
        let actual: number | null = null, num = 0, den: number | null = null, manual: number | null = null;
        if (d.provider && PROVIDERS[d.provider]) {
          const pv = PROVIDERS[d.provider], c = comps.get(d.provider)!.get(uid);
          if (c) { num = c.num; den = c.den; actual = finish(pv.mode, num, den); } else if (pv.mode === 'sum') actual = 0;
        } else {
          const m = manuals.find((x: any) => x.user_id === uid && x.kpi_id === kpiId);
          manual = m ? Number(m.value) : null; actual = manual;
        }
        const j = judge({ actual, target, direction: d.direction, kind: d.kind, progress: p.progress, green_pct: d.green_pct, amber_pct: d.amber_pct });
        items.push({ kpi_id: kpiId, key: d.key, name: d.name, unit: d.unit, direction: d.direction, kind: d.kind, weight: meta.weight, manual: !d.provider, target, target_source: t ? 'user' : target !== null ? 'role_default' : null,
          actual, ...j, _num: num, _den: den, _manual: manual, _provider: d.provider });
      }
      items.sort((a, b) => b.weight - a.weight || a.name.localeCompare(b.name));
      out.set(uid, { user_id: uid, items, overall: overall(items) });
    }
    return out;
  }

  async scorecard(viewer: AuthUser, userId: string, periodKey?: string) {
    if (userId !== viewer.id || !this.policy.can(viewer, 'performance', 'view')) await this.assertCan(viewer, 'view', userId);
    const p = this.period(periodKey);
    const u = await this.db.one(`SELECT u.id, u.full_name, u.email, d.name AS department, u.line_manager_id FROM users u LEFT JOIN departments d ON d.id = u.department_id WHERE u.id = $1`, [userId]);
    if (!u) throw new NotFoundException('User not found');
    const roles = (await this.db.rows<{ key: string }>(`SELECT r.key FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = $1`, [userId])).map((r) => r.key);
    const card = (await this.scorecards([userId], p)).get(userId)!;
    return { user: { id: u.id, name: u.full_name, department: u.department, roles }, period: p, items: card.items.map(strip), overall: card.overall };
  }

  async departmentScorecard(viewer: AuthUser, departmentId: string, periodKey?: string) {
    const p = this.period(periodKey);
    const dept = await this.db.one(`SELECT id, name FROM departments WHERE id = $1`, [departmentId]);
    if (!dept) throw new NotFoundException('Department not found');
    const members = await this.usersInScope(viewer, 'view', { departmentId });
    if (!members.length) throw new ForbiddenException('You cannot see performance data for that department');
    const cards = await this.scorecards(members.map((m) => m.id), p);
    const [defs, deptTargets] = await Promise.all([
      this.db.rows(`SELECT * FROM kpi_definitions WHERE active`),
      this.db.rows(`SELECT kpi_id, target_value FROM kpi_targets WHERE department_id = $1 AND period = $2`, [departmentId, p.key]),
    ]);
    const items: CardItem[] = [];
    for (const d of defs as any[]) {
      const rows = [...cards.values()].map((c) => c.items.find((i) => i.kpi_id === d.id)).filter((i): i is CardItem => !!i);
      if (!rows.length && !deptTargets.some((t: any) => t.kpi_id === d.id)) continue;
      let actual: number | null = null;
      if (d.provider && PROVIDERS[d.provider]) {
        const num = rows.reduce((n, i) => n + (i._num ?? 0), 0), den = rows.some((i) => i._den !== null) ? rows.reduce((n, i) => n + (i._den ?? 0), 0) : null;
        actual = rows.length ? finish(PROVIDERS[d.provider].mode, num, den) : null;
      } else {
        const m = rows.map((i) => i._manual).filter((v): v is number => v !== null && v !== undefined);
        actual = m.length ? (ADDITIVE.has(d.unit) ? m.reduce((a, b) => a + b, 0) : Math.round((m.reduce((a, b) => a + b, 0) / m.length) * 100) / 100) : null;
      }
      const dt = deptTargets.find((t: any) => t.kpi_id === d.id);
      const memberTargets = rows.map((i) => i.target).filter((v): v is number => v !== null);
      const target = dt ? Number(dt.target_value) : memberTargets.length ? (ADDITIVE.has(d.unit) ? memberTargets.reduce((a, b) => a + b, 0) : memberTargets.reduce((a, b) => a + b, 0) / memberTargets.length) : null;
      const j = judge({ actual, target, direction: d.direction, kind: d.kind, progress: p.progress, green_pct: d.green_pct, amber_pct: d.amber_pct });
      items.push({ kpi_id: d.id, key: d.key, name: d.name, unit: d.unit, direction: d.direction, kind: d.kind, weight: Math.max(1, ...rows.map((i) => i.weight)), manual: !d.provider,
        target, target_source: dt ? null : null, actual, ...j } as CardItem);
    }
    items.sort((a, b) => b.weight - a.weight || a.name.localeCompare(b.name));
    return {
      department: dept, period: p, items: items.map(strip), overall: overall(items),
      members: members.map((m) => { const c = cards.get(m.id)!; return { user_id: m.id, name: m.full_name, score: c.overall.score, status: c.overall.status, kpis: c.items.length }; }),
    };
  }

  /** Everyone in scope at a glance, grouped by department. */
  async overview(viewer: AuthUser, periodKey?: string) {
    const p = this.period(periodKey);
    const people = await this.usersInScope(viewer, 'view');
    const cards = await this.scorecards(people.map((x) => x.id), p);
    const rows = people.map((u) => { const c = cards.get(u.id)!; return { user_id: u.id, name: u.full_name, department: u.department ?? 'No department', score: c.overall.score, status: c.overall.status, red: c.items.filter((i) => i.status === 'red').map((i) => i.name) }; });
    const byDept: Record<string, { people: number; scored: number; score_sum: number; green: number; amber: number; red: number }> = {};
    for (const r of rows) {
      const d = (byDept[r.department] ??= { people: 0, scored: 0, score_sum: 0, green: 0, amber: 0, red: 0 });
      d.people++;
      if (r.score !== null) { d.scored++; d.score_sum += r.score; if (r.status === 'green' || r.status === 'amber' || r.status === 'red') d[r.status]++; }
    }
    const scored = rows.filter((r) => r.score !== null).sort((a, b) => b.score! - a.score!);
    return {
      period: p,
      departments: Object.entries(byDept).map(([name, d]) => { const score = d.scored ? Math.round((d.score_sum / d.scored) * 10) / 10 : null; return { department: name, people: d.people, scored: d.scored, score, status: score === null ? 'no_data' : score >= 100 ? 'green' : score >= 80 ? 'amber' : 'red', green: d.green, amber: d.amber, red: d.red }; })
        .sort((a, b) => (b.score ?? -1) - (a.score ?? -1)),
      people: rows, top: scored.slice(0, 5), needs_attention: [...scored].reverse().filter((r) => r.status === 'red').slice(0, 5),
    };
  }

  // ───────── KPI library ─────────

  async library() {
    const defs = await this.db.rows(`SELECT * FROM kpi_definitions ORDER BY active DESC, name`);
    const assigns = await this.db.rows(`SELECT kpi_id, role_key, weight, default_target FROM kpi_assignments ORDER BY role_key`);
    return defs.map((d: any) => ({ ...d, assignments: assigns.filter((a: any) => a.kpi_id === d.id).map(({ kpi_id, ...a }: any) => a) }));
  }

  providers() { return Object.entries(PROVIDERS).map(([key, p]) => ({ key, label: p.label, unit: p.unit })); }

  async createKpi(i: { key: string; name: string; description?: string; unit?: string; direction?: string; kind?: string; provider?: string | null; green_pct?: number; amber_pct?: number }, user: AuthUser) {
    const provider = i.provider ?? null;
    if (provider && !PROVIDERS[provider]) throw new BadRequestException(`Unknown provider ${provider}. See GET /performance/providers.`);
    const unit = provider ? PROVIDERS[provider].unit : i.unit;
    if (!unit) throw new BadRequestException('A KPI entered by hand needs a unit');
    if (provider && i.unit && i.unit !== unit) throw new BadRequestException(`That data source reports in ${unit}`);
    if ((i.amber_pct ?? 80) > (i.green_pct ?? 100)) throw new BadRequestException('The amber threshold cannot be above the green one');
    if (await this.db.one(`SELECT 1 FROM kpi_definitions WHERE key = $1`, [i.key])) throw new ConflictException(`A KPI with key ${i.key} already exists`);
    const k = await this.db.one(`INSERT INTO kpi_definitions (company_id, key, name, description, unit, direction, kind, provider, green_pct, amber_pct, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
      [this.db.companyId, i.key, i.name, i.description ?? null, unit, i.direction ?? 'higher_better', i.kind ?? (provider ? 'cumulative' : 'rate'), provider, i.green_pct ?? 100, i.amber_pct ?? 80, user.id]);
    await this.audit.record({ action: 'kpi.created', entity: 'kpi', entityId: k.id, after: { key: k.key, provider } });
    return k;
  }

  async updateKpi(id: string, patch: { name?: string; description?: string; green_pct?: number; amber_pct?: number; active?: boolean }) {
    const before = await this.db.one(`SELECT * FROM kpi_definitions WHERE id = $1`, [id]);
    if (!before) throw new NotFoundException('KPI not found');
    const green = patch.green_pct ?? before.green_pct, amber = patch.amber_pct ?? before.amber_pct;
    if (amber > green) throw new BadRequestException('The amber threshold cannot be above the green one');
    const row = await this.db.one(`UPDATE kpi_definitions SET name = coalesce($2, name), description = coalesce($3, description), green_pct = $4, amber_pct = $5, active = coalesce($6, active) WHERE id = $1 RETURNING *`,
      [id, patch.name ?? null, patch.description ?? null, green, amber, patch.active ?? null]);
    await this.audit.record({ action: 'kpi.updated', entity: 'kpi', entityId: id, before: { green_pct: before.green_pct, amber_pct: before.amber_pct, active: before.active }, after: { green_pct: row.green_pct, amber_pct: row.amber_pct, active: row.active } });
    return row;
  }

  async assign(kpiId: string, a: { role_key: string; weight?: number; default_target?: number | null }) {
    if (!(await this.db.one(`SELECT 1 FROM kpi_definitions WHERE id = $1`, [kpiId]))) throw new NotFoundException('KPI not found');
    if (a.role_key !== '*' && !(await this.db.one(`SELECT 1 FROM roles WHERE key = $1`, [a.role_key]))) throw new BadRequestException(`Unknown role ${a.role_key}`);
    const row = await this.db.one(`INSERT INTO kpi_assignments (kpi_id, role_key, company_id, weight, default_target) VALUES ($1,$2,$3,$4,$5)
      ON CONFLICT (kpi_id, role_key) DO UPDATE SET weight = EXCLUDED.weight, default_target = EXCLUDED.default_target RETURNING *`, [kpiId, a.role_key, this.db.companyId, a.weight ?? 1, a.default_target ?? null]);
    await this.audit.record({ action: 'kpi.assigned', entity: 'kpi', entityId: kpiId, after: { role_key: a.role_key, weight: row.weight, default_target: row.default_target } });
    return row;
  }

  async unassign(kpiId: string, roleKey: string) {
    const r = await this.db.query(`DELETE FROM kpi_assignments WHERE kpi_id = $1 AND role_key = $2`, [kpiId, roleKey]);
    if (!r.rowCount) throw new NotFoundException('That assignment does not exist');
    await this.audit.record({ action: 'kpi.unassigned', entity: 'kpi', entityId: kpiId, meta: { role_key: roleKey } });
    return { removed: true };
  }

  // ───────── Targets and manual actuals ─────────

  async setTargets(items: { kpi_key: string; period: string; target_value: number; user_id?: string; department_id?: string }[], user: AuthUser) {
    const out: unknown[] = [];
    for (const i of items) {
      this.period(i.period);
      if (!!i.user_id === !!i.department_id) throw new BadRequestException('Give either user_id or department_id');
      const kpi = await this.db.one(`SELECT id, name FROM kpi_definitions WHERE key = $1 AND active`, [i.kpi_key]);
      if (!kpi) throw new BadRequestException(`Unknown KPI ${i.kpi_key}`);
      if (i.user_id) await this.assertCan(user, 'set_targets', i.user_id);
      else if (!(await this.usersInScope(user, 'set_targets', { departmentId: i.department_id })).length) throw new ForbiddenException('You cannot set targets for that department');
      const col = i.user_id ? 'user_id' : 'department_id', val = i.user_id ?? i.department_id;
      const before = await this.db.one(`SELECT target_value FROM kpi_targets WHERE kpi_id = $1 AND ${col} = $2 AND period = $3`, [kpi.id, val, i.period]);
      const row = before
        ? await this.db.one(`UPDATE kpi_targets SET target_value = $4, set_by = $5, set_at = now() WHERE kpi_id = $1 AND ${col} = $2 AND period = $3 RETURNING *`, [kpi.id, val, i.period, i.target_value, user.id])
        : await this.db.one(`INSERT INTO kpi_targets (company_id, kpi_id, ${col}, period, target_value, set_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`, [this.db.companyId, kpi.id, val, i.period, i.target_value, user.id]);
      await this.audit.record({ action: 'kpi.target_set', entity: 'kpi_target', entityId: row.id, before: before ? { target_value: Number(before.target_value) } : undefined, after: { target_value: Number(row.target_value) }, meta: { kpi: i.kpi_key, period: i.period, [col]: val } });
      out.push({ ...row, kpi_key: i.kpi_key });
    }
    return out;
  }

  async listTargets(user: AuthUser, q: { period?: string; user_id?: string; department_id?: string; kpi_key?: string }) {
    const people = (await this.usersInScope(user, 'view')).map((u) => u.id);
    const period = this.period(q.period).key;
    return this.db.rows(
      `SELECT t.id, k.key AS kpi_key, k.name AS kpi, t.period, t.target_value, t.user_id, u.full_name AS person, t.department_id, d.name AS department, sb.full_name AS set_by, t.set_at
         FROM kpi_targets t JOIN kpi_definitions k ON k.id = t.kpi_id LEFT JOIN users u ON u.id = t.user_id LEFT JOIN departments d ON d.id = t.department_id LEFT JOIN users sb ON sb.id = t.set_by
        WHERE t.period = $1 AND (t.user_id = ANY($2::uuid[]) OR (t.department_id IS NOT NULL AND t.department_id IN (SELECT department_id FROM users WHERE id = ANY($2::uuid[]))))
          AND ($3::uuid IS NULL OR t.user_id = $3) AND ($4::uuid IS NULL OR t.department_id = $4) AND ($5::text IS NULL OR k.key = $5) ORDER BY k.name, u.full_name`,
      [period, people, q.user_id ?? null, q.department_id ?? null, q.kpi_key ?? null]);
  }

  async enterActual(i: { kpi_key: string; user_id: string; period: string; value: number; note?: string }, user: AuthUser) {
    this.period(i.period);
    const kpi = await this.db.one(`SELECT id, provider FROM kpi_definitions WHERE key = $1 AND active`, [i.kpi_key]);
    if (!kpi) throw new BadRequestException(`Unknown KPI ${i.kpi_key}`);
    if (kpi.provider) throw new BadRequestException('That KPI is calculated automatically from system data; it cannot be entered by hand');
    await this.assertCan(user, 'enter_actuals', i.user_id);
    const row = await this.db.one(
      `INSERT INTO kpi_manual_actuals (company_id, kpi_id, user_id, period, value, note, entered_by) VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (kpi_id, user_id, period) DO UPDATE SET value = EXCLUDED.value, note = EXCLUDED.note, entered_by = EXCLUDED.entered_by, entered_at = now() RETURNING *`,
      [this.db.companyId, kpi.id, i.user_id, i.period, i.value, i.note ?? null, user.id]);
    await this.audit.record({ action: 'kpi.actual_entered', entity: 'kpi_manual_actual', entityId: row.id, after: { value: i.value }, meta: { kpi: i.kpi_key, user_id: i.user_id, period: i.period } });
    return row;
  }

  // ───────── Sales targets (CRM-08): officer and team, actual against target ─────────

  async salesTargets(viewer: AuthUser, periodKey?: string) {
    const p = this.period(periodKey);
    const scope = this.policy.require(viewer, 'crm', 'view');
    const sc = this.policy.scopeSql(viewer, scope, 'u.id', 1);
    const officers = await this.db.rows(
      `SELECT DISTINCT u.id, u.full_name, u.line_manager_id FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id
        WHERE u.status = 'active' AND r.key IN ('sales_executive', 'sales_manager') AND ${sc.sql} ORDER BY u.full_name`, sc.params);
    const ids = officers.map((o: any) => o.id);
    const [value, count, targets] = await Promise.all([
      PROVIDERS.sales_value.run(this.db, ids, p.from, p.to), PROVIDERS.sales_count.run(this.db, ids, p.from, p.to),
      this.db.rows(`SELECT t.user_id, t.target_value FROM kpi_targets t JOIN kpi_definitions k ON k.id = t.kpi_id WHERE k.key = 'sales_value' AND t.period = $1 AND t.user_id = ANY($2::uuid[])`, [p.key, ids]),
    ]);
    const rows = officers.map((o: any) => {
      const tv = targets.find((t: any) => t.user_id === o.id), actual = value.get(o.id)?.num ?? 0, target = tv ? Number(tv.target_value) : null;
      const j = judge({ actual, target, direction: 'higher_better', kind: 'cumulative', progress: p.progress, green_pct: 100, amber_pct: 80 });
      return { user_id: o.id, name: o.full_name, target_kobo: target, actual_kobo: actual, sales: count.get(o.id)?.num ?? 0, remaining_kobo: target === null ? null : Math.max(0, target - actual), expected_to_date_kobo: j.expected, achievement_pct: j.achievement_pct, status: j.status };
    });
    const withTarget = rows.filter((r: any) => r.target_kobo !== null);
    const team = { officers: rows.length, target_kobo: withTarget.reduce((n: number, r: any) => n + r.target_kobo, 0), actual_kobo: rows.reduce((n: number, r: any) => n + r.actual_kobo, 0), sales: rows.reduce((n: number, r: any) => n + r.sales, 0) };
    const tj = judge({ actual: team.actual_kobo, target: team.target_kobo || null, direction: 'higher_better', kind: 'cumulative', progress: p.progress, green_pct: 100, amber_pct: 80 });
    return { period: p, team: { ...team, achievement_pct: tj.achievement_pct, status: tj.status }, officers: rows };
  }

  async myTarget(userId: string) {
    const p = this.period();
    const [t, v] = await Promise.all([
      this.db.one(`SELECT t.target_value FROM kpi_targets t JOIN kpi_definitions k ON k.id = t.kpi_id WHERE k.key = 'sales_value' AND t.period = $1 AND t.user_id = $2`, [p.key, userId]),
      PROVIDERS.sales_value.run(this.db, [userId], p.from, p.to),
    ]);
    const target = t ? Number(t.target_value) : null, actual = v.get(userId)?.num ?? 0;
    const j = judge({ actual, target, direction: 'higher_better', kind: 'cumulative', progress: p.progress, green_pct: 100, amber_pct: 80 });
    return { period: p.key, target_kobo: target, actual_kobo: actual, achievement_pct: j.achievement_pct, status: j.status };
  }

  // ───────── Alerts to the line manager (PRF-04) ─────────

  private async recipient(userId: string): Promise<string | null> {
    const u = await this.db.one(`SELECT u.line_manager_id, d.head_user_id FROM users u LEFT JOIN departments d ON d.id = u.department_id WHERE u.id = $1`, [userId]);
    if (u?.line_manager_id) return u.line_manager_id;
    if (u?.head_user_id && u.head_user_id !== userId) return u.head_user_id;
    return (await this.db.one<{ id: string }>(`SELECT u.id FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id WHERE r.key = 'company_executive' AND u.id <> $1 AND u.status = 'active' ORDER BY u.id LIMIT 1`, [userId]))?.id ?? null;
  }

  /**
   * Tells line managers about underperformance (a heavily weighted KPI in the red, or a red overall score, judged from 40% of the way
   * through the period) and missed deadlines (several overdue tasks). Each alert is raised once per person and period, and the
   * check itself runs once a day unless forced.
   */
  async runAlerts(force = false): Promise<{ checked: number; raised: number; skipped?: string; appraisals?: { reminded: number } }> {
    const appraisals = await this.appraisals.runJobs();          // overdue appraisal steps are reminded once each, whatever the day's alert check does
    const co = await this.db.one(`SELECT settings FROM companies WHERE id = $1`, [this.db.companyId]);
    const s = (co?.settings ?? {}) as any;
    const todayKey = new Date(Date.now() + Number(s.utc_offset_minutes ?? 60) * 60000).toISOString().slice(0, 10);
    if (!force && s.perf_last_alert_date === todayKey) return { checked: 0, raised: 0, skipped: 'already ran today', appraisals };
    const p = this.period(), threshold = Number(s.perf_overdue_alert_count ?? 3), week = `week-of-${isoWeekStart()}`;
    const users = await this.db.rows<{ id: string; full_name: string }>(`SELECT id, full_name FROM users WHERE status = 'active'`);
    const cards = await this.scorecards(users.map((u) => u.id), p);
    let raised = 0;
    const raise = async (u: { id: string; full_name: string }, kind: string, kpiId: string | null, period: string, detail: object, title: string) => {
      const to = await this.recipient(u.id);
      const row = await this.db.one(`INSERT INTO performance_alerts (company_id, user_id, kind, kpi_id, period, detail, notified_user_id) VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING RETURNING id`,
        [this.db.companyId, u.id, kind, kpiId, period, JSON.stringify(detail), to]);
      if (!row) return;
      raised++;
      await this.notifications.notify([to], { type: 'performance.alert', title, body: kind === 'underperformance' ? 'Review their scorecard and agree what to do.' : 'Deadlines are being missed.', link: { user_id: u.id, period: p.key, alert_id: row.id } });
    };
    for (const u of users) {
      const card = cards.get(u.id)!;
      if (force || p.progress >= 0.4) {
        for (const i of card.items.filter((x) => x.status === 'red' && x.weight >= 2)) {
          await raise(u, 'underperformance', i.kpi_id, p.key, { kpi: i.name, actual: i.actual, expected: i.expected, target: i.target, achievement_pct: i.achievement_pct },
            `${u.full_name}: ${i.name} is behind target (${i.achievement_pct}% of where they should be)`);
        }
        if (card.overall.status === 'red' && card.overall.scored >= 3) {
          await raise(u, 'underperformance', null, p.key, { overall_score: card.overall.score }, `${u.full_name}: overall performance is ${card.overall.score}% of target`);
        }
      }
      const od = card.items.find((i) => i.key === 'overdue_tasks');
      if (od && (od.actual ?? 0) >= threshold) await raise(u, 'missed_deadlines', null, week, { overdue_tasks: od.actual }, `${u.full_name} has ${od.actual} overdue tasks`);
    }
    if (!force) await this.db.query(`UPDATE companies SET settings = settings || $2::jsonb WHERE id = $1`, [this.db.companyId, JSON.stringify({ perf_last_alert_date: todayKey })]);
    return { checked: users.length, raised, appraisals };
  }

  async listAlerts(user: AuthUser, status?: string) {
    const people = (await this.usersInScope(user, 'view')).map((u) => u.id);
    return this.db.rows(
      `SELECT a.id, a.kind, a.period, a.detail, a.created_at, a.acknowledged_at, a.note, u.id AS user_id, u.full_name AS person, k.name AS kpi, n.full_name AS notified, ab.full_name AS acknowledged_by
         FROM performance_alerts a JOIN users u ON u.id = a.user_id LEFT JOIN kpi_definitions k ON k.id = a.kpi_id LEFT JOIN users n ON n.id = a.notified_user_id LEFT JOIN users ab ON ab.id = a.acknowledged_by
        WHERE a.user_id = ANY($1::uuid[]) AND ($2::text IS NULL OR ($2 = 'open' AND a.acknowledged_at IS NULL) OR ($2 = 'acknowledged' AND a.acknowledged_at IS NOT NULL)) ORDER BY a.created_at DESC LIMIT 200`, [people, status ?? null]);
  }

  async acknowledge(id: string, note: string | undefined, user: AuthUser) {
    const a = await this.db.one(`SELECT * FROM performance_alerts WHERE id = $1`, [id]);
    if (!a) throw new NotFoundException('Alert not found');
    if (a.notified_user_id !== user.id) await this.assertCan(user, 'set_targets', a.user_id);     // the manager it went to, or someone who manages that person
    if (a.acknowledged_at) throw new ConflictException('Already acknowledged');
    const row = await this.db.one(`UPDATE performance_alerts SET acknowledged_at = now(), acknowledged_by = $2, note = $3 WHERE id = $1 RETURNING *`, [id, user.id, note ?? null]);
    await this.audit.record({ action: 'performance_alert.acknowledged', entity: 'performance_alert', entityId: id, meta: { note } });
    return row;
  }
}
