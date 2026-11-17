import { BadRequestException, ForbiddenException, Injectable, NotFoundException, OnModuleInit } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DbService } from '../../db/db.service';
import { AuditService } from '../../platform/audit/audit.service';
import { AuthUser } from '../../platform/auth/auth.types';
import { FilesService } from '../../platform/files/files.service';
import { NotificationsService } from '../../platform/notifications/notifications.service';
import { PolicyService } from '../../platform/rbac/policy.service';

export interface DocumentInput { title: string; description?: string; category?: string; file_ref: string; access: 'restricted' | 'company'; department_ids?: string[]; user_ids?: string[] }

/**
 * Documents people upload and share. A document is seen by its owner, by everyone when it is company-wide, and otherwise by the departments
 * and people it is shared with. Sharing with a department includes the departments under it. Documents managers (HR, executives) see all.
 */
@Injectable()
export class DocumentsService implements OnModuleInit {
  constructor(private db: DbService, private audit: AuditService, private files: FilesService, private policy: PolicyService, private notifications: NotificationsService) {}

  onModuleInit() {
    // Whoever may open the document may open its file.
    this.files.registerOwner('library_document', async (user, id) => !!(await this.visible(user, id)));
  }

  /** The department and every department above it: sharing with a department reaches the teams under it. */
  private async deptChain(deptId: string | null): Promise<string[]> {
    if (!deptId) return [];
    const rows = await this.db.rows<{ id: string }>(
      `WITH RECURSIVE up AS (SELECT id, parent_id FROM departments WHERE id = $1 UNION SELECT d.id, d.parent_id FROM departments d JOIN up ON d.id = up.parent_id) SELECT id FROM up`, [deptId]);
    return rows.map((r) => r.id);
  }

  private manages(user: AuthUser) { return this.policy.can(user, 'library', 'manage'); }

  /** SQL condition (and its parameters) for documents `d` that this person may see. */
  private async visibility(user: AuthUser, start: number) {
    const chain = await this.deptChain(user.departmentId ?? null);
    if (this.manages(user)) return { sql: 'TRUE', params: [] as any[] };
    return {
      sql: `(d.access = 'company' OR d.owner_id = $${start} OR EXISTS (SELECT 1 FROM library_shares s WHERE s.document_id = d.id AND ((s.kind = 'user' AND s.target_id = $${start}) OR (s.kind = 'department' AND s.target_id = ANY($${start + 1}::uuid[])))))`,
      params: [user.id, chain],
    };
  }

  async visible(user: AuthUser, id: string) {
    const v = await this.visibility(user, 2);
    return this.db.one(`SELECT d.id FROM library_documents d WHERE d.id = $1 AND d.deleted_at IS NULL AND ${v.sql}`, [id, ...v.params]);
  }

  private async cleanShares(departmentIds: string[] = [], userIds: string[] = []) {
    const deps = departmentIds.length ? await this.db.rows<{ id: string }>(`SELECT id FROM departments WHERE id = ANY($1::uuid[])`, [departmentIds]) : [];
    const usrs = userIds.length ? await this.db.rows<{ id: string }>(`SELECT id FROM users WHERE status = 'active' AND id = ANY($1::uuid[])`, [userIds]) : [];
    return { departments: deps.map((d) => d.id), users: usrs.map((u) => u.id) };
  }

  private row(r: any, user: AuthUser) {
    return {
      id: r.id, title: r.title, description: r.description, category: r.category, access: r.access, file_id: r.file_id, file_name: r.file_name, content_type: r.content_type, size_bytes: Number(r.size_bytes),
      owner_id: r.owner_id, owner_name: r.owner_name, created_at: r.created_at, updated_at: r.updated_at,
      departments: r.departments ?? [], people: r.people ?? [], can_edit: r.owner_id === user.id || this.manages(user),
    };
  }

  private static SELECT = `SELECT d.*, u.full_name AS owner_name,
      coalesce((SELECT json_agg(json_build_object('id', dp.id, 'name', dp.name) ORDER BY dp.name) FROM library_shares s JOIN departments dp ON dp.id = s.target_id WHERE s.document_id = d.id AND s.kind = 'department'), '[]'::json) AS departments,
      coalesce((SELECT json_agg(json_build_object('id', pu.id, 'name', pu.full_name) ORDER BY pu.full_name) FROM library_shares s JOIN users pu ON pu.id = s.target_id WHERE s.document_id = d.id AND s.kind = 'user'), '[]'::json) AS people
    FROM library_documents d JOIN users u ON u.id = d.owner_id`;

  async list(user: AuthUser, q: { q?: string; category?: string; scope?: string }) {
    const v = await this.visibility(user, 1);
    const p: any[] = [...v.params]; const w = ['d.deleted_at IS NULL', v.sql];
    if (q.q) { p.push(`%${q.q}%`); w.push(`(d.title ILIKE $${p.length} OR d.description ILIKE $${p.length} OR d.file_name ILIKE $${p.length})`); }
    if (q.category) { p.push(q.category); w.push(`d.category = $${p.length}`); }
    if (q.scope === 'mine') { p.push(user.id); w.push(`d.owner_id = $${p.length}`); }
    const rows = await this.db.rows(`${DocumentsService.SELECT} WHERE ${w.join(' AND ')} ORDER BY d.created_at DESC LIMIT 500`, p);
    return rows.map((r: any) => this.row(r, user));
  }

  async get(user: AuthUser, id: string) {
    if (!(await this.visible(user, id))) throw new NotFoundException('Document not found');
    const r = await this.db.one(`${DocumentsService.SELECT} WHERE d.id = $1`, [id]);
    return this.row(r, user);
  }

  async create(input: DocumentInput, user: AuthUser) {
    const id = randomUUID();
    const f = await this.files.attach(input.file_ref, 'library_document', id, user);
    const sh = input.access === 'restricted' ? await this.cleanShares(input.department_ids, input.user_ids) : { departments: [], users: [] };
    await this.db.query(
      `INSERT INTO library_documents (id, company_id, title, description, category, access, file_id, file_name, content_type, size_bytes, owner_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [id, this.db.companyId, input.title.trim(), input.description?.trim() || null, input.category?.trim() || null, input.access, f.id, f.name, f.content_type, f.size_bytes, user.id]);
    await this.writeShares(id, sh, user.id);
    await this.audit.record({ action: 'document.created', entity: 'document', entityId: id, after: { title: input.title, access: input.access, departments: sh.departments.length, people: sh.users.length } });
    await this.announce(id, input.title, input.access, sh, user, []);
    return this.get(user, id);
  }

  private async writeShares(id: string, sh: { departments: string[]; users: string[] }, by: string) {
    await this.db.query(`DELETE FROM library_shares WHERE document_id = $1`, [id]);
    for (const d of sh.departments) await this.db.query(`INSERT INTO library_shares (document_id, company_id, kind, target_id, shared_by) VALUES ($1,$2,'department',$3,$4)`, [id, this.db.companyId, d, by]);
    for (const u of sh.users) await this.db.query(`INSERT INTO library_shares (document_id, company_id, kind, target_id, shared_by) VALUES ($1,$2,'user',$3,$4)`, [id, this.db.companyId, u, by]);
  }

  /** Tells the people who now have access (those who did not before). */
  private async announce(id: string, title: string, access: string, sh: { departments: string[]; users: string[] }, user: AuthUser, alreadyHad: string[]) {
    const ids = new Set<string>(sh.users);
    if (access === 'restricted' && sh.departments.length) {
      const members = await this.db.rows<{ id: string }>(
        `WITH RECURSIVE down AS (SELECT id FROM departments WHERE id = ANY($1::uuid[]) UNION SELECT d.id FROM departments d JOIN down ON d.parent_id = down.id)
         SELECT id FROM users WHERE status = 'active' AND department_id IN (SELECT id FROM down)`, [sh.departments]);
      members.forEach((m) => ids.add(m.id));
    }
    const had = new Set(alreadyHad); ids.delete(user.id);
    const to = [...ids].filter((x) => !had.has(x));
    if (to.length) await this.notifications.notify(to, { type: 'document.shared', title: `${user.fullName ?? 'A colleague'} shared a document: ${title}`, link: { document_id: id } });
  }

  async update(id: string, patch: Partial<Omit<DocumentInput, 'file_ref'>> & { file_ref?: string }, user: AuthUser) {
    const before: any = await this.db.one(`SELECT * FROM library_documents WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`, [id]);
    if (!before || !(await this.visible(user, id))) throw new NotFoundException('Document not found');
    if (before.owner_id !== user.id && !this.manages(user)) throw new ForbiddenException('Only the owner or a documents manager can change this document');
    const access = patch.access ?? before.access;
    await this.db.query(`UPDATE library_documents SET title = $2, description = $3, category = $4, access = $5, updated_at = now() WHERE id = $1`,
      [id, patch.title?.trim() || before.title, patch.description !== undefined ? patch.description.trim() || null : before.description, patch.category !== undefined ? patch.category.trim() || null : before.category, access]);
    if (patch.file_ref) {
      const f = await this.files.attach(patch.file_ref, 'library_document', id, user);
      await this.db.query(`UPDATE library_documents SET file_id = $2, file_name = $3, content_type = $4, size_bytes = $5 WHERE id = $1`, [id, f.id, f.name, f.content_type, f.size_bytes]);
      await this.audit.record({ action: 'document.file_replaced', entity: 'document', entityId: id, meta: { file: f.name } });
    }
    if (patch.department_ids !== undefined || patch.user_ids !== undefined || patch.access !== undefined) {
      const old = await this.db.rows<{ kind: string; target_id: string }>(`SELECT kind, target_id FROM library_shares WHERE document_id = $1`, [id]);
      const cur = { departments: old.filter((o) => o.kind === 'department').map((o) => o.target_id), users: old.filter((o) => o.kind === 'user').map((o) => o.target_id) };
      const sh = access === 'restricted' ? await this.cleanShares(patch.department_ids ?? cur.departments, patch.user_ids ?? cur.users) : { departments: [], users: [] };
      await this.writeShares(id, sh, user.id);
      await this.audit.record({ action: 'document.access_changed', entity: 'document', entityId: id, before: { access: before.access, departments: cur.departments.length, people: cur.users.length }, after: { access, departments: sh.departments.length, people: sh.users.length } });
      await this.announce(id, patch.title ?? before.title, access, sh, user, cur.users);
    }
    return this.get(user, id);
  }

  /** Deleting hides the document for everyone; the file and its record stay in the system for the audit trail. */
  async remove(id: string, user: AuthUser) {
    const d: any = await this.db.one(`SELECT * FROM library_documents WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`, [id]);
    if (!d || !(await this.visible(user, id))) throw new NotFoundException('Document not found');
    if (d.owner_id !== user.id && !this.manages(user)) throw new ForbiddenException('Only the owner or a documents manager can delete this document');
    await this.db.query(`UPDATE library_documents SET deleted_at = now(), deleted_by = $2 WHERE id = $1`, [id, user.id]);
    await this.audit.record({ action: 'document.deleted', entity: 'document', entityId: id, meta: { title: d.title, by: user.id } });
    return { id, deleted: true };
  }
}
