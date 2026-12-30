import { BadGatewayException, BadRequestException, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { DbService } from '../../db/db.service';
import { decryptJson, encryptJson } from '../../common/crypto';
import { AuditService } from '../../platform/audit/audit.service';
import { AuthUser } from '../../platform/auth/auth.types';
import { FilesService } from '../../platform/files/files.service';
import { DocumentsService } from '../workspace/documents.service';

/**
 * The company's Zoho WorkDrive, inside Tri-OP. One connection for the company (made once by an administrator with a Zoho "Self Client"), then people with
 * the Workspace permission browse, upload, download, share and organise files without leaving Tri-OP. The refresh token is kept encrypted; the access
 * token is short-lived and kept in memory. Zoho's own sharing and permissions still apply to the connected account.
 */
export const ZOHO_DCS = ['com', 'eu', 'in', 'com.au', 'jp', 'ca', 'sa', 'uk'];
/** What the Self Client needs to be given: read the team and its folders, and work with files and share links. */
export const ZOHO_SCOPES = 'WorkDrive.team.READ,WorkDrive.workspace.READ,WorkDrive.files.ALL,WorkDrive.links.ALL,WorkDrive.files.sharing.CREATE,ZohoSearch.securesearch.READ';
/** The kinds of Zoho file that can be made from Tri-OP, and the type Zoho calls each. */
export const ZOHO_KINDS: Record<string, string> = { writer: 'zw', sheet: 'zohosheet', show: 'zohoshow' };
const MAX_DOWNLOAD = 100 * 1024 * 1024;
/** Zoho's addresses for a data centre. The environment can point them elsewhere (a test stand-in); normally they are Zoho's own. */
const urls = (dc: string) => ({
  accounts: process.env.ZOHO_ACCOUNTS_URL || `https://accounts.zoho.${dc}`,
  api: process.env.ZOHO_API_URL || `https://www.zohoapis.${dc}/workdrive/api/v1`,
  download: process.env.ZOHO_DOWNLOAD_URL || `https://download.zoho.${dc}/v1/workdrive/download`,
});

interface Cfg { dc: string; client_id: string; client_secret_enc?: string; refresh_token_enc?: string; connected_at?: string; account_email?: string; account_name?: string; user_id?: string; team_id?: string; team_name?: string }
export interface Item { id: string; name: string; folder: boolean; type: string | null; ext: string | null; size: number | null; modified: string | null; owner: string | null; permalink: string | null; content_type: string | null; parent_id: string | null }

const tokens = new Map<string, { token: string; exp: number }>();
const rootsCache = new Map<string, { at: number; data: any }>();

@Injectable()
export class ZohoService {
  constructor(private db: DbService, private audit: AuditService, private files: FilesService, private documents: DocumentsService) {}

  // ───────── Connection ─────────

  private async cfg(): Promise<Cfg | null> {
    const co: any = await this.db.one(`SELECT settings->'zoho' AS z FROM companies WHERE id = $1`, [this.db.companyId]);
    return co?.z ?? null;
  }
  private async save(z: Cfg | null) {
    await this.db.query(`UPDATE companies SET settings = CASE WHEN $2::jsonb IS NULL THEN settings - 'zoho' ELSE jsonb_set(settings, '{zoho}', $2::jsonb, true) END WHERE id = $1`, [this.db.companyId, z ? JSON.stringify(z) : null]);
    tokens.delete(this.db.companyId); rootsCache.delete(this.db.companyId);
  }

  async status(canConnect: boolean) {
    const z = await this.cfg();
    return {
      configured: !!(z?.client_id && z.client_secret_enc), connected: !!z?.refresh_token_enc, dc: z?.dc ?? 'com', account_email: z?.account_email ?? null, account_name: z?.account_name ?? null,
      team_name: z?.team_name ?? null, connected_at: z?.connected_at ?? null, dcs: ZOHO_DCS, scopes: ZOHO_SCOPES,
      ...(canConnect ? { client_id: z?.client_id ?? '', has_secret: !!z?.client_secret_enc } : {}),
    };
  }

  /** Saves the Zoho client and exchanges the one-time grant code for a lasting connection. */
  async connect(d: { dc: string; client_id: string; client_secret?: string; code: string }, actorId: string) {
    if (!ZOHO_DCS.includes(d.dc)) throw new BadRequestException('Choose the data centre your Zoho account is in');
    const prev = await this.cfg();
    const secret = d.client_secret?.trim() || (prev?.client_secret_enc ? String(decryptJson(prev.client_secret_enc)) : '');
    if (!secret) throw new BadRequestException('The client secret is needed');
    const body = new URLSearchParams({ grant_type: 'authorization_code', client_id: d.client_id.trim(), client_secret: secret, code: d.code.trim() });
    const r = await this.post(`${urls(d.dc).accounts}/oauth/v2/token`, body);
    if (!r.refresh_token) throw new BadRequestException(`Zoho did not accept the code: ${r.error ? String(r.error).replace(/_/g, ' ') : 'no refresh token returned'}. Generate a new code in the Zoho API Console (it works once, for ten minutes) and paste it straight away.`);
    const z: Cfg = { dc: d.dc, client_id: d.client_id.trim(), client_secret_enc: encryptJson(secret), refresh_token_enc: encryptJson(r.refresh_token), connected_at: new Date().toISOString() };
    await this.save(z);
    tokens.set(this.db.companyId, { token: r.access_token, exp: Date.now() + (Number(r.expires_in) || 3600) * 1000 - 60_000 });
    try {
      const me = await this.api('GET', '/users/me');
      const u = me?.data; z.user_id = u?.id; z.account_email = u?.attributes?.email_id ?? u?.attributes?.email ?? null; z.account_name = u?.attributes?.display_name ?? u?.attributes?.name ?? null;
      const t = await this.api('GET', `/users/${z.user_id}/teams`);
      z.team_id = t?.data?.[0]?.id; z.team_name = t?.data?.[0]?.attributes?.name ?? null;
      await this.save(z);
    } catch (e: any) {
      await this.save(null);
      throw new BadRequestException(`Connected to Zoho, but WorkDrive refused: ${e?.message ?? e}. Check that the grant was created with these scopes: ${ZOHO_SCOPES}`);
    }
    await this.audit.record({ action: 'workspace.zoho_connected', entity: 'company', entityId: this.db.companyId, meta: { by: actorId, account: z.account_email, dc: z.dc } });
    return this.status(true);
  }

  async disconnect(actorId: string) {
    const z = await this.cfg();
    if (z?.refresh_token_enc) {                      // best effort: tell Zoho to forget the token
      try { await this.post(`${urls(z.dc).accounts}/oauth/v2/token/revoke?token=${encodeURIComponent(String(decryptJson(z.refresh_token_enc)))}`, new URLSearchParams()); } catch { /* the local disconnect is what matters */ }
    }
    await this.save(null);
    await this.audit.record({ action: 'workspace.zoho_disconnected', entity: 'company', entityId: this.db.companyId, meta: { by: actorId } });
    return this.status(true);
  }

  // ───────── Talking to Zoho ─────────

  private async post(url: string, body: URLSearchParams): Promise<any> {
    const res = await fetch(url, { method: 'POST', body, headers: { 'content-type': 'application/x-www-form-urlencoded' }, signal: AbortSignal.timeout(20_000) }).catch((e) => { throw new BadGatewayException(`Could not reach Zoho: ${e?.message ?? e}`); });
    return res.json().catch(() => ({}));
  }

  private async accessToken(force = false): Promise<{ token: string; z: Cfg }> {
    const z = await this.cfg();
    if (!z?.refresh_token_enc || !z.client_secret_enc) throw new ServiceUnavailableException('Zoho is not connected yet. An administrator can connect it in Workspace.');
    const hit = tokens.get(this.db.companyId);
    if (hit && !force && hit.exp > Date.now()) return { token: hit.token, z };
    const r = await this.post(`${urls(z.dc).accounts}/oauth/v2/token`, new URLSearchParams({ grant_type: 'refresh_token', client_id: z.client_id, client_secret: String(decryptJson(z.client_secret_enc)), refresh_token: String(decryptJson(z.refresh_token_enc)) }));
    if (!r.access_token) throw new ServiceUnavailableException(`Zoho would not give access (${r.error ? String(r.error).replace(/_/g, ' ') : 'no answer'}). An administrator needs to connect Zoho again.`);
    tokens.set(this.db.companyId, { token: r.access_token, exp: Date.now() + (Number(r.expires_in) || 3600) * 1000 - 60_000 });
    return { token: r.access_token, z };
  }

  private errorText(j: any, status: number) {
    const e = j?.errors?.[0]; return String(e?.title ?? e?.detail ?? e?.message ?? j?.message ?? j?.error ?? `Zoho answered ${status}`).slice(0, 240);
  }

  /** A WorkDrive API call. Retries once with a fresh token when the first one has expired. */
  private async api(method: string, path: string, o: { query?: Record<string, any>; body?: any; form?: FormData; retry?: boolean } = {}): Promise<any> {
    const { token, z } = await this.accessToken(o.retry === false);
    const u = new URL(`${urls(z.dc).api}${path}`);
    for (const [k, v] of Object.entries(o.query ?? {})) if (v !== undefined && v !== null) u.searchParams.set(k, String(v));
    const headers: Record<string, string> = { authorization: `Zoho-oauthtoken ${token}`, accept: 'application/vnd.api+json' };
    if (o.body !== undefined) headers['content-type'] = 'application/json';
    const res = await fetch(u, { method, headers, body: o.form ?? (o.body !== undefined ? JSON.stringify(o.body) : undefined), signal: AbortSignal.timeout(60_000) }).catch((e) => { throw new BadGatewayException(`Could not reach Zoho: ${e?.message ?? e}`); });
    if (res.status === 401 && o.retry !== false) { tokens.delete(this.db.companyId); return this.api(method, path, { ...o, retry: false }); }
    const text = await res.text(); let j: any = {}; try { j = text ? JSON.parse(text) : {}; } catch { /* not JSON */ }
    if (!res.ok) {
      if (/SCOPE/i.test(text)) throw new BadGatewayException('Zoho needs more permission for this. An administrator should connect again in Workspace, Connection, using the scope line shown there.');
      throw new BadGatewayException(`Zoho: ${this.errorText(j, res.status)}`);
    }
    return j;
  }

  /** Tries each address until one answers, so a small difference between Zoho plans or versions does not break the screen. */
  private async firstOf(paths: string[], query?: Record<string, any>) {
    let last: any;
    for (const p of paths) { try { return await this.api('GET', p, { query }); } catch (e: any) { last = e; } }
    throw last;
  }

  private ms(a: any): string | null {
    const n = Number(a?.modified_time_in_millisecond ?? a?.modified_time_ms);
    if (Number.isFinite(n) && n > 0) return new Date(n).toISOString();
    const d = a?.modified_time ? new Date(a.modified_time) : null; return d && !isNaN(+d) ? d.toISOString() : null;
  }
  private norm(d: any): Item {
    const a = d?.attributes ?? {};
    const size = Number(a.storage_info?.size_in_bytes ?? a.storage_info?.size ?? a.size ?? 0);
    return { id: String(d.id), name: String(a.name ?? a.display_attr_name ?? ''), folder: a.is_folder === true || a.type === 'folder', type: a.type ?? null, ext: a.extn ?? null, size: size > 0 ? size : null,
      modified: this.ms(a), owner: a.created_by ?? a.owner ?? null, permalink: a.permalink ?? null, content_type: a.content_type ?? a.mime_type ?? null, parent_id: a.parent_id ?? null };
  }

  // ───────── Browsing ─────────

  /** The places to start from: the team's workspaces (team folders) and the connected person's own folders. */
  async roots() {
    const z = await this.cfg(); if (!z?.refresh_token_enc) throw new ServiceUnavailableException('Zoho is not connected yet.');
    const hit = rootsCache.get(this.db.companyId); if (hit && Date.now() - hit.at < 60_000) return hit.data;
    const out: { id: string; name: string; kind: 'team' | 'mine' }[] = []; const tried: string[] = [];
    if (z.team_id) {
      try {
        const w = await this.firstOf([`/teams/${z.team_id}/workspaces`, `/teams/${z.team_id}/teamfolders`]);
        for (const x of w.data ?? []) out.push({ id: String(x.id), name: String(x.attributes?.name ?? x.attributes?.display_name ?? 'Team folder'), kind: 'team' });
      } catch (e: any) { tried.push(String(e?.message ?? e)); }
    }
    if (z.user_id) {
      try {
        const p = await this.firstOf([`/users/${z.user_id}/privatespace`, `/teams/${z.team_id}/users/${z.user_id}/privatespace`]);
        const f = (p.data ?? [])[0]; if (f) out.unshift({ id: String(f.id), name: 'My folders', kind: 'mine' });
      } catch (e: any) { tried.push(String(e?.message ?? e)); }
    }
    const data = { account: z.account_email ?? null, team: z.team_name ?? null, roots: out, note: out.length ? null : (tried[0] ?? 'Zoho returned no folders for this account.') };
    rootsCache.set(this.db.companyId, { at: Date.now(), data });
    return data;
  }

  async list(folderId: string, offset = 0, limit = 100) {
    const q = { 'page[limit]': limit, 'page[offset]': offset, sort: 'name' };
    const r = await this.firstOf([`/files/${encodeURIComponent(folderId)}/files`, `/teamfolders/${encodeURIComponent(folderId)}/files`], q);
    const items = (r.data ?? []).map((d: any) => this.norm(d)).sort((a: Item, b: Item) => Number(b.folder) - Number(a.folder) || a.name.localeCompare(b.name));
    return { items, next_offset: (r.data ?? []).length >= limit ? offset + limit : null };
  }

  async info(id: string): Promise<Item> {
    const r = await this.api('GET', `/files/${encodeURIComponent(id)}`);
    if (!r?.data) throw new NotFoundException('File not found in Zoho');
    return this.norm(r.data);
  }

  // ───────── Changing things ─────────

  async createFolder(parentId: string, name: string, actorId: string) {
    const r = await this.api('POST', '/files', { body: { data: { attributes: { name: name.trim(), parent_id: parentId }, type: 'files' } } });
    await this.audit.record({ action: 'workspace.folder_created', entity: 'zoho_item', entityId: null, meta: { by: actorId, name, parent: parentId } });
    return this.norm(r.data);
  }

  /** A new, empty Zoho Writer document, Sheet spreadsheet or Show presentation in a folder. It opens in Zoho's own editor. */
  async createDocument(parentId: string, name: string, kind: string, actorId: string) {
    const type = ZOHO_KINDS[kind]; if (!type) throw new BadRequestException('Choose a document, a spreadsheet or a presentation');
    const r = await this.api('POST', '/files', { body: { data: { attributes: { name: name.trim(), parent_id: parentId, service_type: type }, type: 'files' } } });
    let it = this.norm(r.data);
    if (!it.permalink) { try { it = await this.info(it.id); } catch { /* the link is a convenience */ } }
    await this.audit.record({ action: 'workspace.document_created', entity: 'zoho_item', entityId: null, meta: { by: actorId, name, kind, folder: parentId } });
    return { ...it, url: it.permalink };
  }

  /** A file from Tri-OP's Documents (or any file the person may open) copied into a Zoho folder. */
  async sendFile(fileId: string, folderId: string, user: AuthUser) {
    const f = await this.files.download(user, fileId);
    return this.upload(folderId, { originalname: f.name, buffer: f.data, mimetype: f.contentType }, user.id);
  }

  /** A file from Zoho kept in Tri-OP's Documents, visible only to the person until they share it. */
  async saveToDocuments(id: string, user: AuthUser) {
    const f = await this.download(id);
    const up = await this.files.upload(user, { originalname: f.name, buffer: f.buffer, size: f.buffer.length }, 'library');
    const doc: any = await this.documents.create({ title: f.name.replace(/\.[^.]+$/, '') || f.name, file_ref: up.ref, access: 'restricted', description: 'Copied from Zoho Workspace' }, user);
    await this.audit.record({ action: 'workspace.saved_to_documents', entity: 'zoho_item', entityId: null, meta: { by: user.id, id, name: f.name } });
    return { id: doc.id, title: doc.title };
  }

  async rename(id: string, name: string, actorId: string) {
    const r = await this.api('PATCH', `/files/${encodeURIComponent(id)}`, { body: { data: { attributes: { name: name.trim() }, type: 'files' } } });
    await this.audit.record({ action: 'workspace.renamed', entity: 'zoho_item', entityId: null, meta: { by: actorId, id, name } });
    return this.norm(r.data);
  }

  /** Moves it to Zoho's trash, where it can still be restored from Zoho. */
  async trash(id: string, actorId: string) {
    await this.api('PATCH', `/files/${encodeURIComponent(id)}`, { body: { data: { attributes: { status: '51' }, type: 'files' } } });
    await this.audit.record({ action: 'workspace.trashed', entity: 'zoho_item', entityId: null, meta: { by: actorId, id } });
    return { id, trashed: true };
  }

  async upload(folderId: string, file: { originalname: string; buffer: Buffer; mimetype?: string }, actorId: string, overwrite = false) {
    const form = new FormData();
    form.set('parent_id', folderId); form.set('override-name-exist', overwrite ? 'true' : 'false');
    form.set('content', new Blob([file.buffer], { type: file.mimetype || 'application/octet-stream' }), file.originalname);
    const r = await this.api('POST', '/upload', { form });
    await this.audit.record({ action: 'workspace.uploaded', entity: 'zoho_item', entityId: null, meta: { by: actorId, name: file.originalname, size: file.buffer.length, folder: folderId } });
    const d = (r.data ?? [])[0];
    return d ? this.norm(d) : { ok: true };
  }

  // ───────── Search, trash, versions, inviting people ─────────

  /** Finds files and folders by name or content across the whole team (what Zoho's own search finds). */
  async search(q: string, offset = 0, limit = 30) {
    const z = await this.cfg(); if (!z?.team_id) throw new ServiceUnavailableException('Zoho is not connected yet.');
    const r = await this.api('GET', `/teams/${z.team_id}/records`, { query: { 'search[all]': q, 'page[limit]': limit, 'page[offset]': offset } });
    const items = (r.data ?? []).map((d: any) => this.norm(d));
    return { items, next_offset: (r.data ?? []).length >= limit ? offset + limit : null };
  }

  /** What is in a folder's trash. Zoho names this differently for team folders and folders inside them, so both are tried. */
  async trashed(folderId: string) {
    const r = await this.firstOf([`/files/${encodeURIComponent(folderId)}/trashedfiles`, `/teamfolders/${encodeURIComponent(folderId)}/trashedfiles`], { 'page[limit]': 100 });
    return (r.data ?? []).map((d: any) => this.norm(d));
  }

  async versions(id: string) {
    const r = await this.api('GET', `/files/${encodeURIComponent(id)}/versions`);
    return (r.data ?? []).map((d: any, i: number) => { const a = d.attributes ?? {}; return { id: String(d.id ?? i), number: a.version_number ?? a.version ?? (r.data.length - i), size: Number(a.storage_info?.size_in_bytes ?? a.size ?? 0) || null, modified: this.ms(a), by: a.modified_by ?? a.created_by ?? a.uploaded_by ?? null, note: a.version_comment ?? a.description ?? null }; });
  }

  /** A new version of a file: uploaded over it, so Zoho keeps the old one in the file's history. */
  async uploadVersion(id: string, file: { originalname: string; buffer: Buffer; mimetype?: string }, actorId: string) {
    const it = await this.info(id);
    if (!it.parent_id) throw new BadRequestException('Zoho did not say where this file is, so a new version cannot be added from here. Open it in Zoho.');
    const form = new FormData(); form.set('parent_id', it.parent_id); form.set('override-name-exist', 'true');
    form.set('content', new Blob([file.buffer], { type: file.mimetype || 'application/octet-stream' }), it.name);
    await this.api('POST', '/upload', { form });
    await this.audit.record({ action: 'workspace.version_uploaded', entity: 'zoho_item', entityId: null, meta: { by: actorId, id, name: it.name, size: file.buffer.length } });
    return { ok: true, name: it.name };
  }

  /** Gives a named person access to a file or folder inside Zoho (Zoho emails them). View or edit. */
  async invite(id: string, email: string, role: 'view' | 'edit', actorId: string, note?: string) {
    const it = await this.info(id);
    await this.api('POST', '/permissions', { body: { data: { attributes: { resource_id: id, shared_type: 'personal', email_id: email, role_id: role === 'edit' ? '5' : '34', send_notification_mail: true, ...(note ? { shared_message: note.slice(0, 300) } : {}) }, type: 'permissions' } } });
    await this.audit.record({ action: 'workspace.invited', entity: 'zoho_item', entityId: null, meta: { by: actorId, id, name: it.name, email, role } });
    return { ok: true };
  }

  /** Moves a file or folder into another folder. */
  async move(id: string, toFolderId: string, actorId: string) {
    if (id === toFolderId) throw new BadRequestException('A folder cannot be moved into itself');
    const r = await this.api('PATCH', `/files/${encodeURIComponent(id)}`, { body: { data: { attributes: { parent_id: toFolderId }, type: 'files' } } });
    await this.audit.record({ action: 'workspace.moved', entity: 'zoho_item', entityId: null, meta: { by: actorId, id, to: toFolderId } });
    return this.norm(r.data);
  }

  /** Copies a file into another folder. */
  async copy(id: string, toFolderId: string, actorId: string) {
    const r = await this.api('POST', `/files/${encodeURIComponent(id)}/copy`, { body: { data: { attributes: { resource_id: toFolderId }, type: 'files' } } });
    await this.audit.record({ action: 'workspace.copied', entity: 'zoho_item', entityId: null, meta: { by: actorId, id, to: toFolderId } });
    const d = Array.isArray(r.data) ? r.data[0] : r.data;
    return d ? this.norm(d) : { ok: true };
  }

  /** Brings back something that was moved to the trash. */
  async restore(id: string, actorId: string) {
    await this.api('PATCH', `/files/${encodeURIComponent(id)}`, { body: { data: { attributes: { status: '1' }, type: 'files' } } });
    await this.audit.record({ action: 'workspace.restored', entity: 'zoho_item', entityId: null, meta: { by: actorId, id } });
    return { id, restored: true };
  }

  /** A share link to a file or folder: view-only, with the choices Zoho offers (whether it may be downloaded, and when it stops working). */
  async shareLink(id: string, actorId: string, o: { allow_download?: boolean; expires?: string } = {}) {
    const it = await this.info(id);
    if (it.permalink && o.allow_download === undefined && !o.expires) return { url: it.permalink };
    const attributes: Record<string, any> = { resource_id: id, link_name: it.name.slice(0, 60), request_user_data: false, allow_download: o.allow_download ?? true, role_id: '34' };
    if (o.expires) attributes.expiration_date = o.expires;
    const r = await this.api('POST', '/links', { body: { data: { attributes, type: 'links' } } });
    const url = r?.data?.attributes?.link ?? r?.data?.attributes?.permalink;
    if (!url) throw new BadGatewayException('Zoho did not return a link');
    await this.audit.record({ action: 'workspace.link_created', entity: 'zoho_item', entityId: null, meta: { by: actorId, id, name: it.name, expires: o.expires ?? null, download: o.allow_download ?? true } });
    return { url };
  }

  /** The file's bytes, for viewing or downloading in Tri-OP. */
  async download(id: string): Promise<{ buffer: Buffer; contentType: string; name: string }> {
    const it = await this.info(id);
    if (it.folder) throw new BadRequestException('A folder cannot be downloaded');
    if (it.size && it.size > MAX_DOWNLOAD) throw new BadRequestException('That file is larger than 100 MB. Open it in Zoho instead.');
    const get = async (force: boolean) => {
      const { token, z } = await this.accessToken(force);
      return fetch(`${urls(z.dc).download}/${encodeURIComponent(id)}`, { headers: { authorization: `Zoho-oauthtoken ${token}` }, signal: AbortSignal.timeout(120_000) }).catch((e) => { throw new BadGatewayException(`Could not reach Zoho: ${e?.message ?? e}`); });
    };
    let res = await get(false);
    if (res.status === 401) { tokens.delete(this.db.companyId); res = await get(true); }
    if (!res.ok) throw new BadGatewayException(`Zoho would not give the file (${res.status})`);
    const buffer = Buffer.from(await res.arrayBuffer());
    return { buffer, contentType: (res.headers.get('content-type') || it.content_type || 'application/octet-stream').split(';')[0], name: it.name };
  }
}
