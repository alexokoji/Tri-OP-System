import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, PayloadTooLargeException, UnsupportedMediaTypeException } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { cfg } from '../../config';
import { DbService } from '../../db/db.service';
import { AuditService } from '../audit/audit.service';
import { AuthUser } from '../auth/auth.types';
import { PolicyService } from '../rbac/policy.service';
import { StorageService } from '../storage/storage.service';
import { StorageNotFound } from '../storage/storage.types';
import { detect, fileIdOf, safeName } from './sniff';

export type AccessCheck = (user: AuthUser, ownerId: string) => Promise<boolean>;

/**
 * Uploaded files. A file is private to its uploader until a record takes it (a task, an HR document, a payment proof ...);
 * from then on whoever may open that record may open the file. The record's own module says who that is.
 */
@Injectable()
export class FilesService {
  private checkers = new Map<string, AccessCheck>();
  constructor(private db: DbService, private storage: StorageService, private audit: AuditService, private policy: PolicyService) {}

  /** Each module registers who may open files attached to its records. */
  registerOwner(ownerType: string, check: AccessCheck) { this.checkers.set(ownerType, check); }

  async upload(user: AuthUser, f: { originalname: string; buffer: Buffer; size: number } | undefined, purpose?: string) {
    if (!f?.buffer?.length) throw new BadRequestException('Choose a file to upload');
    if (f.buffer.length > cfg.maxUploadBytes) throw new PayloadTooLargeException(`Files can be up to ${Math.round(cfg.maxUploadBytes / 1048576)} MB`);
    const name = safeName(f.originalname);
    const kind = detect(f.buffer, name);
    if (!kind) throw new UnsupportedMediaTypeException('That kind of file is not accepted. Use PDF, images (PNG, JPG, GIF, WebP), Word, Excel, PowerPoint, CSV, text or ZIP, with a matching file extension.');
    const id = randomUUID(), d = new Date();
    const key = `${this.db.companyId}/${d.getUTCFullYear()}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${id}`;
    await this.storage.provider.put(key, f.buffer, kind.type);
    const row = await this.db.one(
      `INSERT INTO files (id, company_id, storage_key, name, content_type, size_bytes, sha256, uploaded_by, purpose) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [id, this.db.companyId, key, name, kind.type, f.buffer.length, createHash('sha256').update(f.buffer).digest('hex'), user.id, purpose ?? null]);
    return this.describe(row);
  }

  describe(r: any) {
    return { id: r.id, ref: `file:${r.id}`, name: r.name, content_type: r.content_type, size_bytes: Number(r.size_bytes), download_url: `/files/${r.id}/download`, created_at: r.created_at, attached: !!r.owner_type };
  }

  /** Turns a stored reference into something a client can open: file references become download links, web links stay as they are. */
  link(ref: string | null | undefined): string | null {
    if (!ref) return null;
    const id = fileIdOf(ref);
    return id ? `/files/${id}/download` : ref;
  }

  private async row(id: string) {
    const r = await this.db.one(`SELECT * FROM files WHERE id = $1`, [id]);
    if (!r) throw new NotFoundException('File not found');
    return r;
  }

  async canOpen(user: AuthUser, r: any): Promise<boolean> {
    if (r.uploaded_by === user.id) return true;
    const check = r.owner_type ? this.checkers.get(r.owner_type) : undefined;
    if (!check) return false;          // not yet attached, or attached to something with no access rule: only the uploader
    try { return await check(user, r.owner_id); } catch { return false; }
  }

  async meta(user: AuthUser, id: string) {
    const r = await this.row(id);
    if (!(await this.canOpen(user, r))) throw new NotFoundException('File not found');
    return { ...this.describe(r), uploaded_by: r.uploaded_by, owner_type: r.owner_type };
  }

  /** For the integration API: the bytes of a file attached to one of the named kinds of record (the website may load estate pictures; nothing else). */
  async downloadOfKinds(id: string, kinds: string[]) {
    const r = await this.row(id);
    if (!r.owner_type || !kinds.includes(r.owner_type)) throw new NotFoundException('File not found');
    let data: Buffer;
    try { data = await this.storage.provider.get(r.storage_key); } catch (e) { if (e instanceof StorageNotFound) throw new NotFoundException('The stored file is missing'); throw e; }
    return { data, name: r.name as string, contentType: r.content_type as string };
  }

  /** For a public page that sends people to a file kept with one record (a published form's brochure): only that record's own file. */
  async downloadOwned(id: string, ownerType: string, ownerId: string) {
    const r = await this.row(id);
    if (r.owner_type !== ownerType || r.owner_id !== ownerId) throw new NotFoundException('File not found');
    let data: Buffer;
    try { data = await this.storage.provider.get(r.storage_key); } catch (e) { if (e instanceof StorageNotFound) throw new NotFoundException('The stored file is missing'); throw e; }
    return { data, name: r.name as string, contentType: r.content_type as string };
  }

  async download(user: AuthUser, id: string) {
    const r = await this.row(id);
    if (!(await this.canOpen(user, r))) throw new NotFoundException('File not found');
    let data: Buffer;
    try { data = await this.storage.provider.get(r.storage_key); } catch (e) { if (e instanceof StorageNotFound) throw new NotFoundException('The stored file is missing'); throw e; }
    if (createHash('sha256').update(data).digest('hex') !== r.sha256) throw new ConflictException('The stored file does not match its record and was not sent');
    if (['employee_document', 'client_nin_document'].includes(r.owner_type)) await this.audit.record({ action: 'file.downloaded', entity: 'file', entityId: id, meta: { owner_type: r.owner_type, owner_id: r.owner_id } });
    return { data, name: r.name, contentType: r.content_type as string };
  }

  /**
   * A record takes a file. The caller must have uploaded it, and it must not belong to another record.
   * Returns the file's details so the record can store its name, type and size.
   */
  async attach(ref: string, ownerType: string, ownerId: string, user: Pick<AuthUser, 'id'>) {
    const id = fileIdOf(ref);
    if (!id) throw new BadRequestException('Not a file reference');
    const r = await this.row(id);
    if (r.uploaded_by !== user.id) throw new NotFoundException('File not found');
    if (r.owner_type && (r.owner_type !== ownerType || r.owner_id !== ownerId)) throw new ConflictException('That file is already attached to something else. Upload it again to use it here.');
    if (!r.owner_type) await this.db.query(`UPDATE files SET owner_type = $2, owner_id = $3, attached_at = now() WHERE id = $1`, [id, ownerType, ownerId]);
    return { id, name: r.name as string, content_type: r.content_type as string, size_bytes: Number(r.size_bytes) };
  }

  /** For a record that has not been created yet: checks the file is the caller's and still free, and that is all. */
  async assertUsable(ref: string, user: Pick<AuthUser, 'id'>) {
    const id = fileIdOf(ref);
    if (!id) throw new BadRequestException('Not a file reference');
    const r = await this.row(id);
    if (r.uploaded_by !== user.id || r.owner_type) throw new NotFoundException('File not found');
    return { id, name: r.name as string, content_type: r.content_type as string, size_bytes: Number(r.size_bytes) };
  }

  async remove(user: AuthUser, id: string) {
    const r = await this.row(id);
    const manager = this.policy.can(user, 'files', 'manage');
    if (!manager && !(r.uploaded_by === user.id && !r.owner_type)) throw new ForbiddenException('Only the uploader can delete a file, and only before it is attached');
    await this.db.query(`DELETE FROM files WHERE id = $1`, [id]);
    await this.storage.provider.delete(r.storage_key);
    await this.audit.record({ action: 'file.deleted', entity: 'file', entityId: id, meta: { name: r.name, owner_type: r.owner_type, by: user.id } });
    return { deleted: true };
  }

  /** Deletes the files kept with one record that are not in the list to keep (a form's old banner after a new one is chosen). */
  async removeOwned(ownerType: string, ownerId: string, keepIds: string[]) {
    const old = await this.db.rows<{ id: string; storage_key: string }>(`SELECT id, storage_key FROM files WHERE owner_type = $1 AND owner_id = $2 AND NOT (id = ANY($3::uuid[]))`, [ownerType, ownerId, keepIds]);
    for (const f of old) { await this.db.query(`DELETE FROM files WHERE id = $1`, [f.id]); await this.storage.provider.delete(f.storage_key).catch(() => undefined); }
    return old.length;
  }

  async usage() {
    const total = await this.db.one(`SELECT count(*)::int AS files, coalesce(sum(size_bytes), 0)::bigint AS bytes, count(*) FILTER (WHERE owner_type IS NULL)::int AS unattached FROM files`);
    const byOwner = await this.db.rows(`SELECT coalesce(owner_type, 'unattached') AS owner_type, count(*)::int AS files, coalesce(sum(size_bytes), 0)::bigint AS bytes FROM files GROUP BY 1 ORDER BY 3 DESC`);
    return { driver: this.storage.provider.name, files: total!.files, bytes: Number(total!.bytes), unattached: total!.unattached, by_owner: byOwner.map((r: any) => ({ ...r, bytes: Number(r.bytes) })), max_upload_bytes: cfg.maxUploadBytes };
  }

  /** Files nobody took within a day are deleted (including files a form visitor uploaded but never sent). */
  async runJobs(): Promise<{ purged: number }> {
    const old = await this.db.rows<{ id: string; storage_key: string }>(`SELECT id, storage_key FROM files WHERE (owner_type IS NULL OR owner_type = 'form_upload') AND created_at < now() - interval '24 hours' LIMIT 500`);
    for (const f of old) {
      await this.db.query(`DELETE FROM files WHERE id = $1`, [f.id]);
      await this.storage.provider.delete(f.storage_key).catch(() => undefined);
    }
    return { purged: old.length };
  }
}
