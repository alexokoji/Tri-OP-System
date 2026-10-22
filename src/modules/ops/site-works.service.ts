import { BadRequestException, ConflictException, Injectable, NotFoundException, OnModuleInit } from '@nestjs/common';
import { DbService } from '../../db/db.service';
import { AuditService } from '../../platform/audit/audit.service';
import { AuthUser } from '../../platform/auth/auth.types';
import { FilesService } from '../../platform/files/files.service';
import { fileIdOf } from '../../platform/files/sniff';
import { NotificationsService } from '../../platform/notifications/notifications.service';
import { ProjectsService } from './projects.service';

export const COST_CATEGORIES = ['works', 'materials', 'labour', 'equipment', 'professional', 'other'] as const;
export const ESTATE_DEV = 'estate_development';

/**
 * OPS-13 Development projects per estate (for example Velcrest site works), built on the project engine: contractors and what they were
 * contracted for, cost entries against the project budget, and site photos. A project is an estate development project when its
 * linked_type is estate_development; linked_id then names the estate.
 */
@Injectable()
export class SiteWorksService implements OnModuleInit {
  constructor(private db: DbService, private audit: AuditService, private notifications: NotificationsService, private projects: ProjectsService, private files: FilesService) {}

  onModuleInit() {
    // Whoever can see the project can open its site photos
    this.files.registerOwner('project_photo', async (user, projectId) => { try { await this.projects.requireProject(user, projectId); return true; } catch { return false; } });
  }

  // ───────── The site-works view ─────────

  async view(projectId: string, user: AuthUser) {
    const p = await this.projects.requireProject(user, projectId);
    const [contractors, costs, photos, estate] = await Promise.all([
      this.db.rows(`SELECT c.*, coalesce((SELECT sum(x.amount_kobo) FROM project_costs x WHERE x.contractor_id = c.id AND x.voided_at IS NULL), 0)::bigint AS spent_kobo,
                           (SELECT count(*)::int FROM project_costs x WHERE x.contractor_id = c.id AND x.voided_at IS NULL) AS entries
                      FROM project_contractors c WHERE c.project_id = $1 ORDER BY (c.status = 'active') DESC, c.name`, [projectId]),
      this.db.rows(`SELECT x.*, u.full_name AS recorded_by_name FROM project_costs x LEFT JOIN users u ON u.id = x.recorded_by WHERE x.project_id = $1 ORDER BY x.cost_date DESC, x.created_at DESC`, [projectId]),
      this.db.rows(`SELECT ph.*, u.full_name AS uploaded_by_name, m.name AS milestone FROM project_photos ph LEFT JOIN users u ON u.id = ph.uploaded_by LEFT JOIN milestones m ON m.id = ph.milestone_id WHERE ph.project_id = $1 ORDER BY coalesce(ph.taken_on, ph.created_at::date) DESC, ph.created_at DESC`, [projectId]),
      p.linked_type === ESTATE_DEV && p.linked_id && /^[0-9a-f-]{36}$/i.test(p.linked_id) ? this.db.one(`SELECT id, code, name, location FROM estates WHERE id = $1`, [p.linked_id]) : null,
    ]);
    const live = costs.filter((c: any) => !c.voided_at);
    const spent = live.reduce((n: number, c: any) => n + Number(c.amount_kobo), 0);
    const committed = contractors.filter((c: any) => c.status !== 'terminated').reduce((n: number, c: any) => n + Number(c.contract_value_kobo), 0);
    const budget = p.budget_kobo === null ? null : Number(p.budget_kobo);
    const by = (key: (c: any) => string) => { const m = new Map<string, number>(); for (const c of live) m.set(key(c), (m.get(key(c)) ?? 0) + Number(c.amount_kobo)); return [...m].map(([k, v]) => ({ key: k, amount_kobo: v })).sort((a, b) => b.amount_kobo - a.amount_kobo); };
    return {
      project: { id: p.id, code: p.code, name: p.name, status: p.status, linked_type: p.linked_type, linked_id: p.linked_id, estate },
      summary: {
        budget_kobo: budget, spent_kobo: spent, committed_kobo: committed, remaining_kobo: budget === null ? null : budget - spent,
        used_pct: budget ? Math.round((spent / budget) * 1000) / 10 : null, over_budget: budget !== null && spent > budget, near_budget: budget ? spent > budget * 0.85 && spent <= budget : false,
        committed_over_budget: budget !== null && committed > budget, cost_entries: live.length, photos: photos.length,
      },
      contractors: contractors.map((c: any) => ({ ...c, balance_kobo: Number(c.contract_value_kobo) - Number(c.spent_kobo), over_contract: Number(c.contract_value_kobo) > 0 && Number(c.spent_kobo) > Number(c.contract_value_kobo) })),
      costs: costs.map((c: any) => ({ ...c, voided: !!c.voided_at })),
      by_category: by((c) => c.category), by_contractor: by((c) => c.contractor_name), by_month: by((c) => String(c.cost_date).slice(0, 7)).sort((a, b) => a.key.localeCompare(b.key)),
      photos: photos.map((ph: any) => ({ ...ph, download_url: this.files.link(ph.file_ref) })),
    };
  }

  // ───────── Contractors ─────────

  async addContractor(projectId: string, i: { name: string; trade?: string; contact_name?: string; phone?: string; email?: string; contract_value_kobo?: number; note?: string }, user: AuthUser) {
    const p = await this.projects.requireEditor(user, projectId);
    const dup = await this.db.one(`SELECT id FROM project_contractors WHERE project_id = $1 AND lower(name) = lower($2)`, [projectId, i.name.trim()]);
    if (dup) throw new ConflictException('That contractor is already on this project');
    const c = await this.db.one(
      `INSERT INTO project_contractors (company_id, project_id, name, trade, contact_name, phone, email, contract_value_kobo, note, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
      [this.db.companyId, projectId, i.name.trim(), i.trade ?? null, i.contact_name ?? null, i.phone ?? null, i.email ?? null, i.contract_value_kobo ?? 0, i.note ?? null, user.id]);
    await this.audit.record({ action: 'project_contractor.added', entity: 'project', entityId: projectId, after: { project: p.code, contractor: c.name, contract_value_kobo: c.contract_value_kobo } });
    await this.warnCommitment(p, user);
    return c;
  }

  async updateContractor(projectId: string, contractorId: string, patch: Record<string, any>, user: AuthUser) {
    const p = await this.projects.requireEditor(user, projectId);
    const before = await this.db.one(`SELECT * FROM project_contractors WHERE id = $1 AND project_id = $2`, [contractorId, projectId]);
    if (!before) throw new NotFoundException('Contractor not found');
    const allowed = ['name', 'trade', 'contact_name', 'phone', 'email', 'contract_value_kobo', 'status', 'note'];
    const sets: string[] = []; const params: any[] = [contractorId];
    for (const k of allowed) if (patch[k] !== undefined) { params.push(patch[k]); sets.push(`${k} = $${params.length}`); }
    if (!sets.length) return before;
    if (patch.name && patch.name.toLowerCase() !== before.name.toLowerCase() && await this.db.one(`SELECT 1 FROM project_contractors WHERE project_id = $1 AND lower(name) = lower($2) AND id <> $3`, [projectId, patch.name, contractorId])) throw new ConflictException('Another contractor on this project has that name');
    const after = await this.db.one(`UPDATE project_contractors SET ${sets.join(', ')} WHERE id = $1 RETURNING *`, params);
    if (patch.name) await this.db.query(`UPDATE project_costs SET contractor_name = $2 WHERE contractor_id = $1`, [contractorId, after.name]);
    await this.audit.record({ action: 'project_contractor.updated', entity: 'project', entityId: projectId, before: Object.fromEntries(sets.map((s) => [s.split(' ')[0], before[s.split(' ')[0]]])), after: Object.fromEntries(sets.map((s) => [s.split(' ')[0], after[s.split(' ')[0]]])), meta: { project: p.code } });
    if (patch.contract_value_kobo !== undefined) await this.warnCommitment(p, user);
    return after;
  }

  /** Tells the owner once contracts add up to more than the budget. */
  private async warnCommitment(p: any, user: AuthUser) {
    if (p.budget_kobo === null || p.budget_kobo === undefined) return;
    const c = await this.db.one<{ n: number }>(`SELECT coalesce(sum(contract_value_kobo), 0)::bigint AS n FROM project_contractors WHERE project_id = $1 AND status <> 'terminated'`, [p.id]);
    if (Number(c!.n) > Number(p.budget_kobo)) await this.notifications.notify([p.owner_id].filter((x) => x !== user.id), { type: 'project.over_committed', title: `Contracts on ${p.code} now exceed its budget`, body: p.name, link: { project_id: p.id } });
  }

  // ───────── Costs ─────────

  async addCost(projectId: string, i: { contractor_id?: string; contractor?: string; description: string; amount_kobo: number; cost_date: string; category?: string; reference?: string }, user: AuthUser) {
    const p = await this.projects.requireEditor(user, projectId);
    if (['cancelled'].includes(p.status)) throw new ConflictException(`This project is ${p.status}`);
    if (i.cost_date > new Date().toISOString().slice(0, 10)) throw new BadRequestException('The cost date cannot be in the future');
    let contractor: any = null;
    if (i.contractor_id) {
      contractor = await this.db.one(`SELECT * FROM project_contractors WHERE id = $1 AND project_id = $2`, [i.contractor_id, projectId]);
      if (!contractor) throw new BadRequestException('That contractor is not on this project');
    } else if (i.contractor?.trim()) {
      contractor = await this.db.one(`SELECT * FROM project_contractors WHERE project_id = $1 AND lower(name) = lower($2)`, [projectId, i.contractor.trim()]);
      if (!contractor) contractor = await this.db.one(`INSERT INTO project_contractors (company_id, project_id, name, created_by) VALUES ($1,$2,$3,$4) RETURNING *`, [this.db.companyId, projectId, i.contractor.trim(), user.id]);
    } else throw new BadRequestException('Say which contractor the cost is for');
    if (contractor.status === 'terminated') throw new ConflictException(`${contractor.name} is terminated on this project`);
    const before = await this.spent(projectId);
    const row = await this.db.one(
      `INSERT INTO project_costs (company_id, project_id, contractor_id, contractor_name, description, category, amount_kobo, cost_date, reference, recorded_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
      [this.db.companyId, projectId, contractor.id, contractor.name, i.description.trim(), i.category ?? 'works', i.amount_kobo, i.cost_date, i.reference ?? null, user.id]);
    await this.audit.record({ action: 'project_cost.recorded', entity: 'project', entityId: projectId, after: { project: p.code, contractor: contractor.name, amount_kobo: i.amount_kobo, description: i.description } });
    const warnings: string[] = [];
    const after = before + i.amount_kobo;
    if (p.budget_kobo !== null && p.budget_kobo !== undefined) {
      const budget = Number(p.budget_kobo);
      if (before <= budget && after > budget) { warnings.push('This takes the project over its budget.'); await this.notifications.notify([p.owner_id], { type: 'project.over_budget', critical: true, title: `${p.code} is over budget`, body: `${p.name}: spent more than its budget`, link: { project_id: projectId } }); }
      else if (before <= budget * 0.85 && after > budget * 0.85 && after <= budget) { warnings.push('The project has now used more than 85% of its budget.'); await this.notifications.notify([p.owner_id], { type: 'project.budget_warning', title: `${p.code} has used over 85% of its budget`, body: p.name, link: { project_id: projectId } }); }
    }
    const spentOnContractor = (await this.db.one<{ n: number }>(`SELECT coalesce(sum(amount_kobo), 0)::bigint AS n FROM project_costs WHERE contractor_id = $1 AND voided_at IS NULL`, [contractor.id]))!.n;
    if (Number(contractor.contract_value_kobo) > 0 && Number(spentOnContractor) > Number(contractor.contract_value_kobo) && Number(spentOnContractor) - i.amount_kobo <= Number(contractor.contract_value_kobo)) {
      warnings.push(`Payments to ${contractor.name} now exceed their contract value.`);
      await this.notifications.notify([p.owner_id], { type: 'project.over_contract', title: `${contractor.name} is paid beyond their contract on ${p.code}`, link: { project_id: projectId } });
    }
    return { ...row, warnings };
  }

  private async spent(projectId: string) {
    return Number((await this.db.one<{ n: number }>(`SELECT coalesce(sum(amount_kobo), 0)::bigint AS n FROM project_costs WHERE project_id = $1 AND voided_at IS NULL`, [projectId]))!.n);
  }

  /** A mistaken entry is voided with a reason and stays visible; it no longer counts. */
  async voidCost(projectId: string, costId: string, reason: string, user: AuthUser) {
    const p = await this.projects.requireEditor(user, projectId);
    const c = await this.db.one(`SELECT * FROM project_costs WHERE id = $1 AND project_id = $2 FOR UPDATE`, [costId, projectId]);
    if (!c) throw new NotFoundException('Cost entry not found');
    if (c.voided_at) throw new ConflictException('That entry is already voided');
    const row = await this.db.one(`UPDATE project_costs SET voided_at = now(), voided_by = $2, void_reason = $3 WHERE id = $1 RETURNING *`, [costId, user.id, reason]);
    await this.audit.record({ action: 'project_cost.voided', entity: 'project', entityId: projectId, before: { amount_kobo: c.amount_kobo, description: c.description }, meta: { project: p.code, reason } });
    return row;
  }

  async costsCsv(projectId: string, user: AuthUser) {
    const v = await this.view(projectId, user);
    const q = (x: unknown) => `"${String(x ?? '').replace(/"/g, '""')}"`;
    const lines = ['Date,Contractor,Work done,Category,Reference,Amount (NGN),Recorded by,Status'];
    for (const c of v.costs) lines.push([c.cost_date, c.contractor_name, c.description, c.category, c.reference, (Number(c.amount_kobo) / 100).toFixed(2), c.recorded_by_name, c.voided ? `Voided: ${c.void_reason}` : 'Counted'].map(q).join(','));
    return lines.join('\n');
  }

  // ───────── Photos ─────────

  async addPhoto(projectId: string, i: { file_ref: string; caption?: string; taken_on?: string; milestone_id?: string }, user: AuthUser) {
    const p = await this.projects.requireEditor(user, projectId);
    if (!fileIdOf(i.file_ref)) throw new BadRequestException('Upload the photo first, then give its file reference');
    if (i.milestone_id && !(await this.db.one(`SELECT 1 FROM milestones WHERE id = $1 AND project_id = $2`, [i.milestone_id, projectId]))) throw new BadRequestException('That milestone belongs to a different project');
    const f = await this.files.attach(i.file_ref, 'project_photo', projectId, user);
    if (!f.content_type.startsWith('image/')) throw new BadRequestException('Site photos must be images (PNG, JPG, GIF or WebP)');
    const row = await this.db.one(
      `INSERT INTO project_photos (company_id, project_id, file_ref, file_name, caption, taken_on, milestone_id, uploaded_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [this.db.companyId, projectId, i.file_ref, f.name, i.caption?.trim() || null, i.taken_on ?? null, i.milestone_id ?? null, user.id]);
    await this.audit.record({ action: 'project_photo.added', entity: 'project', entityId: projectId, meta: { project: p.code, file: f.name } });
    return { ...row, download_url: this.files.link(row.file_ref) };
  }

  async removePhoto(projectId: string, photoId: string, user: AuthUser) {
    const p = await this.projects.requireEditor(user, projectId);
    const ph = await this.db.one(`SELECT * FROM project_photos WHERE id = $1 AND project_id = $2`, [photoId, projectId]);
    if (!ph) throw new NotFoundException('Photo not found');
    await this.db.query(`DELETE FROM project_photos WHERE id = $1`, [photoId]);
    await this.audit.record({ action: 'project_photo.removed', entity: 'project', entityId: projectId, meta: { project: p.code, file: ph.file_name, caption: ph.caption } });
    return { removed: true };
  }
}
