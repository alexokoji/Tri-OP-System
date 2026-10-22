import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { DbService } from '../../db/db.service';
import { CxService } from '../../modules/cx/cx.service';
import { ProjectsService } from '../../modules/ops/projects.service';
import { AuditService } from '../audit/audit.service';
import { AuthUser } from '../auth/auth.types';
import { PolicyService } from '../rbac/policy.service';
import { ChannelsSeed } from '../../seed/channels.seed';
import { GoogleAuth, GoogleDrive, parseDriveUrl } from './google';

export const LINK_TYPES = ['client', 'plot', 'sale', 'employee_document', 'project', 'ticket'] as const;
export type LinkType = (typeof LINK_TYPES)[number];
export const LINK_CATEGORIES = ['receipt', 'archive', 'survey', 'contract', 'other'] as const;

const COLS = `l.id, l.entity_type, l.entity_id, l.url, l.provider, l.drive_id, l.kind, l.category, l.title, l.note, l.verified, l.drive_name, l.mime_type, l.checked_at, l.check_error, l.added_by, u.full_name AS added_by_name, l.created_at`;

/**
 * Links to Google Drive files and folders on a record: a client's old receipts, a plot's survey plan, a sale's agreement, an employee document,
 * a project's folder, a ticket's evidence. Each record type is guarded like the record itself. Without Google credentials only the shape of the
 * link is checked; with them the file's existence, name and type are checked and stored.
 */
@Injectable()
export class LinkedDocsService {
  constructor(private db: DbService, private audit: AuditService, private policy: PolicyService, private projects: ProjectsService, private cx: CxService, private seed: ChannelsSeed) {}

  /** Refuses unless the person may see (or change) the record the links hang off. */
  async access(user: AuthUser, type: LinkType, id: string, need: 'view' | 'edit') {
    switch (type) {
      case 'client': {
        this.policy.require(user, 'crm', need);
        if (!(await this.db.one(`SELECT 1 FROM clients WHERE id = $1 AND deleted_at IS NULL`, [id]))) throw new NotFoundException('Client not found');
        return;
      }
      case 'plot': {
        this.policy.require(user, 'inventory', need);
        if (!(await this.db.one(`SELECT 1 FROM plots WHERE id = $1`, [id]))) throw new NotFoundException('Plot not found');
        return;
      }
      case 'sale': {
        const sc = this.policy.scopeSql(user, this.policy.require(user, 'crm', need), 's.officer_id', 2);
        if (!(await this.db.one(`SELECT 1 FROM sales s WHERE s.id = $1 AND ${sc.sql}`, [id, ...sc.params]))) throw new NotFoundException('Sale not found');
        return;
      }
      case 'employee_document': {
        const d = await this.db.one<any>(`SELECT d.id, e.user_id FROM employee_documents d JOIN employees e ON e.id = d.employee_id WHERE d.id = $1`, [id]);
        if (!d) throw new NotFoundException('Document not found');
        const hr = this.policy.can(user, 'hr', 'documents');
        if (need === 'edit' ? !hr : !(hr || d.user_id === user.id)) throw new ForbiddenException('Restricted to the employee and HR');
        return;
      }
      case 'project': {
        if (need === 'edit') await this.projects.requireEditor(user, id); else await this.projects.requireProject(user, id);
        return;
      }
      case 'ticket': {
        await this.cx.visible(user, id, need);
        return;
      }
    }
  }

  private view = (r: any) => ({ ...r });

  async list(user: AuthUser, type: LinkType, id: string) {
    await this.seed.ensure();
    await this.access(user, type, id, 'view');
    const rows = await this.db.rows(`SELECT ${COLS} FROM linked_documents l LEFT JOIN users u ON u.id = l.added_by WHERE l.entity_type = $1 AND l.entity_id = $2 ORDER BY l.created_at DESC`, [type, id]);
    return rows.map(this.view);
  }

  async add(user: AuthUser, i: { entity_type: LinkType; entity_id: string; url: string; title: string; note?: string; category?: string }) {
    await this.access(user, i.entity_type, i.entity_id, 'edit');
    const ref = parseDriveUrl(i.url);
    const title = i.title.trim();
    if (title.length < 2) throw new BadRequestException('Give the link a title');
    const check = await GoogleDrive.check(ref.drive_id);
    if (check.checked && !check.ok && !check.transient) throw new BadRequestException(check.error);
    const r = await this.db.attempt(() => this.db.one<any>(
      `INSERT INTO linked_documents (company_id, entity_type, entity_id, url, drive_id, kind, category, title, note, verified, drive_name, mime_type, checked_at, check_error, added_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING id`,
      [this.db.companyId, i.entity_type, i.entity_id, ref.url, ref.drive_id, check.kind ?? ref.kind, i.category ?? 'other', title, i.note?.trim() || null, check.checked && check.ok, check.name ?? null, check.mime_type ?? null, check.checked ? new Date().toISOString() : null, check.checked && !check.ok ? check.error : null, user.id]));
    if (!r.ok) throw new ConflictException('That file or folder is already linked here');
    await this.audit.record({ action: 'linked_document.added', entity: 'linked_document', entityId: r.value.id, after: { entity_type: i.entity_type, entity_id: i.entity_id, url: ref.url, title, verified: check.checked && check.ok } });
    return this.one(r.value.id);
  }

  private async one(id: string) {
    const row = await this.db.one(`SELECT ${COLS} FROM linked_documents l LEFT JOIN users u ON u.id = l.added_by WHERE l.id = $1`, [id]);
    if (!row) throw new NotFoundException('Link not found');
    return this.view(row);
  }

  private async load(user: AuthUser, id: string, need: 'view' | 'edit') {
    const l = await this.db.one<any>(`SELECT * FROM linked_documents WHERE id = $1`, [id]);
    if (!l) throw new NotFoundException('Link not found');
    await this.access(user, l.entity_type, l.entity_id, need);
    return l;
  }

  async update(user: AuthUser, id: string, patch: { title?: string; note?: string | null; category?: string }) {
    const l = await this.load(user, id, 'edit');
    const row = await this.db.one(`UPDATE linked_documents SET title = coalesce($2, title), note = CASE WHEN $3::boolean THEN $4 ELSE note END, category = coalesce($5, category) WHERE id = $1 RETURNING id`, [id, patch.title?.trim() || null, patch.note !== undefined, patch.note?.trim() || null, patch.category ?? null]);
    await this.audit.record({ action: 'linked_document.updated', entity: 'linked_document', entityId: id, before: { title: l.title, note: l.note, category: l.category }, after: patch });
    return this.one(row!.id);
  }

  /** Removes the link (never the file in Drive). The person who added it may take it off; so may anyone who may change the record. */
  async remove(user: AuthUser, id: string) {
    const l = await this.db.one<any>(`SELECT * FROM linked_documents WHERE id = $1`, [id]);
    if (!l) throw new NotFoundException('Link not found');
    if (l.added_by === user.id) await this.access(user, l.entity_type, l.entity_id, 'view'); else await this.access(user, l.entity_type, l.entity_id, 'edit');
    await this.db.query(`DELETE FROM linked_documents WHERE id = $1`, [id]);
    await this.audit.record({ action: 'linked_document.removed', entity: 'linked_document', entityId: id, before: { entity_type: l.entity_type, entity_id: l.entity_id, url: l.url, title: l.title } });
    return { removed: true };
  }

  /** The screen opens the link itself; this records that someone did. */
  async opened(user: AuthUser, id: string) {
    const l = await this.load(user, id, 'view');
    await this.audit.record({ action: 'linked_document.opened', entity: 'linked_document', entityId: id, meta: { entity_type: l.entity_type, entity_id: l.entity_id, title: l.title, by: user.email } });
    return { url: l.url };
  }

  /** Asks Google again whether the file is there (needs credentials). */
  async recheck(user: AuthUser, id: string) {
    const l = await this.load(user, id, 'edit');
    const check = await GoogleDrive.check(l.drive_id);
    if (!check.checked) throw new ConflictException('Google Drive is not connected, so links can only be checked for their shape');
    await this.db.query(`UPDATE linked_documents SET verified = $2, drive_name = coalesce($3, drive_name), mime_type = coalesce($4, mime_type), kind = coalesce($5, kind), checked_at = now(), check_error = $6 WHERE id = $1`,
      [id, check.ok, check.name ?? null, check.mime_type ?? null, check.kind ?? null, check.ok ? null : check.error ?? null]);
    return this.one(id);
  }

  // ───────── Administration ─────────

  async status() {
    await this.seed.ensure();
    const [byType, totals] = await Promise.all([
      this.db.rows<{ entity_type: string; n: number }>(`SELECT entity_type, count(*)::int AS n FROM linked_documents GROUP BY entity_type`),
      this.db.one<any>(`SELECT count(*)::int AS total, count(*) FILTER (WHERE verified)::int AS verified, count(*) FILTER (WHERE check_error IS NOT NULL)::int AS with_errors FROM linked_documents`),
    ]);
    const configured = GoogleDrive.configured();
    return {
      configured, mode: configured ? 'verified' : 'link_shape_only', service_account: GoogleAuth.email(),
      note: configured ? 'Links are checked with Google Drive when they are added: the file must exist and be shared with the service account.' : 'Google credentials are not set, so only the shape of a link is checked (drive.google.com or docs.google.com). Set GOOGLE_SERVICE_ACCOUNT_JSON to check files in Drive.',
      links: totals?.total ?? 0, verified: totals?.verified ?? 0, with_errors: totals?.with_errors ?? 0, by_type: Object.fromEntries(byType.map((b) => [b.entity_type, b.n])),
    };
  }

  /** Tries a link without saving it. */
  async test(url: string) {
    const ref = parseDriveUrl(url);
    const check = await GoogleDrive.check(ref.drive_id);
    return { ...ref, checked: check.checked, ok: check.ok, name: check.name ?? null, mime_type: check.mime_type ?? null, error: check.error ?? null };
  }
}
