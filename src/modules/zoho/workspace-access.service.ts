import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { DbService } from '../../db/db.service';
import { AuditService } from '../../platform/audit/audit.service';
import { AuthUser } from '../../platform/auth/auth.types';
import { ZohoService, Item } from './zoho.service';

/**
 * Who may open what in Workspace. Tri-OP connects one Zoho account, so Zoho cannot tell staff apart; these rules do.
 *
 *  - A folder can have rules (a role, a department or a person, at a level: view, upload or manage). Everything inside follows the nearest rules above it.
 *  - Where no folder above has rules, each person's Workspace permission decides (view, upload or manage for the roles that have them).
 *  - Whoever holds the "connect" permission (the Super Admin) looks after Workspace and can open everything; nobody else gets that for free, so a chief
 *    executive sees only what the rules give them.
 */
export type Level = 'view' | 'upload' | 'manage';
const RANK: Record<Level, number> = { view: 1, upload: 2, manage: 3 };
const best = (a: Level | null, b: Level | null): Level | null => (!a ? b : !b ? a : RANK[a] >= RANK[b] ? a : b);
export interface Rule { id: string; folder_id: string; folder_name: string; kind: 'role' | 'department' | 'user'; target_id: string; level: Level }

@Injectable()
export class WorkspaceAccessService {
  private chains = new Map<string, { chain: string[]; at: number }>();
  constructor(private db: DbService, private zoho: ZohoService, private audit: AuditService) {}

  // ───────── Where something sits ─────────

  /** The item and its folders above it, nearest first. Kept for ten minutes, and learnt for free whenever a folder is listed. */
  async chain(id: string): Promise<string[]> {
    const hit = this.chains.get(this.db.companyId + id); if (hit && Date.now() - hit.at < 10 * 60_000) return hit.chain;
    const out: string[] = []; let cur: string | null = id;
    for (let i = 0; i < 20 && cur; i++) {
      const known = this.chains.get(this.db.companyId + cur);
      if (known && Date.now() - known.at < 10 * 60_000) { out.push(...known.chain); break; }
      out.push(cur);
      let it: Item; try { it = await this.zoho.info(cur); } catch { break; }
      cur = it.parent_id && it.parent_id !== cur ? it.parent_id : null;
    }
    this.chains.set(this.db.companyId + id, { chain: out, at: Date.now() });
    return out;
  }
  remember(childId: string, parentChain: string[]) { this.chains.set(this.db.companyId + childId, { chain: [childId, ...parentChain], at: Date.now() }); }

  // ───────── What a person may do ─────────

  private fromPermission(u: AuthUser): Level | null {
    const p = u.perms?.workspace ?? {};
    return p.manage ? 'manage' : p.upload ? 'upload' : p.view ? 'view' : null;
  }
  private isAdmin(u: AuthUser) { return !!u.perms?.workspace?.connect; }

  /** The level for one chain, given the rules of every folder in it. */
  private levelIn(u: AuthUser, chain: string[], rules: any[]): Level | null {
    if (this.isAdmin(u)) return 'manage';
    for (const fid of chain) {
      const rs = rules.filter((r) => r.folder_id === fid);
      if (!rs.length) continue;
      let lv: Level | null = null;
      for (const r of rs) if (r.kind === 'role' ? u.roles.includes(r.target_id) : r.kind === 'department' ? u.departmentId === r.target_id : r.target_id === u.id) lv = best(lv, r.level);
      return lv;
    }
    return this.fromPermission(u);
  }
  private async rulesFor(ids: string[]) {
    return ids.length ? this.db.rows<any>(`SELECT folder_id, kind, target_id, level FROM workspace_access WHERE folder_id = ANY($1::text[])`, [ids]) : [];
  }

  async level(u: AuthUser, id: string): Promise<Level | null> {
    const chain = await this.chain(id);
    return this.levelIn(u, chain, await this.rulesFor(chain));
  }
  /** Stops with a plain message when the person may not do this to this item. */
  async require(u: AuthUser, id: string, need: Level): Promise<Level> {
    const lv = await this.level(u, id);
    if (!lv) throw new ForbiddenException('You do not have access to this in Workspace.');
    if (RANK[lv] < RANK[need]) throw new ForbiddenException(need === 'manage' ? 'You can open this but not change it. Ask a Workspace manager.' : 'You can open this but not add to it.');
    return lv;
  }

  /** What is in a folder that the person may see, each with the level they have on it. A folder with its own rules is hidden from those it does not name. */
  async filterItems(u: AuthUser, folderId: string, items: Item[]) {
    const parentChain = await this.chain(folderId);
    for (const it of items) this.remember(it.id, parentChain);
    const folders = items.filter((i) => i.folder).map((i) => i.id);
    const rules = await this.rulesFor([...new Set([...parentChain, ...folders])]);
    const out: (Item & { level: Level })[] = [];
    for (const it of items) { const lv = this.levelIn(u, [it.id, ...parentChain], rules); if (lv) out.push({ ...it, level: lv }); }
    return { items: out, level: this.levelIn(u, parentChain, rules) };
  }

  /** Search results the person may open (each result's folders are checked against the rules). */
  async filterFound(u: AuthUser, items: Item[]) {
    const out: (Item & { level: Level })[] = [];
    for (const it of items) {
      const chain = it.parent_id ? await this.chain(it.parent_id) : [];
      const full = [it.id, ...chain]; this.chains.set(this.db.companyId + it.id, { chain: full, at: Date.now() });
      const lv = this.levelIn(u, full, await this.rulesFor(full));
      if (lv) out.push({ ...it, level: lv });
    }
    return out;
  }

  async filterRoots(u: AuthUser, roots: { id: string; name: string; kind: string }[]) {
    for (const r of roots) this.remember(r.id, []);
    const rules = await this.rulesFor(roots.map((r) => r.id));
    return roots.map((r) => ({ ...r, level: this.levelIn(u, [r.id], rules) })).filter((r) => r.level) as (typeof roots[number] & { level: Level })[];
  }

  // ───────── Rules (managers) ─────────

  async rules(u: AuthUser, folderId: string, name?: string) {
    await this.require(u, folderId, 'manage');
    const chain = await this.chain(folderId);
    const all = await this.rulesFor(chain);
    const own = await this.db.rows<any>(`SELECT id, folder_id, folder_name, kind, target_id, level FROM workspace_access WHERE folder_id = $1 ORDER BY kind, created_at`, [folderId]);
    const above = chain.slice(1).find((f) => all.some((r) => r.folder_id === f)) ?? null;
    const names = await this.names(own);
    return { folder_id: folderId, name: name ?? null, own: own.map((r: any) => ({ ...r, who: names.get(r.kind + ':' + r.target_id) ?? r.target_id })), inherited_from: above, default_level: this.fromPermission(u), is_admin: this.isAdmin(u) };
  }

  private async names(rules: any[]) {
    const m = new Map<string, string>();
    const ids = (k: string) => [...new Set(rules.filter((r) => r.kind === k).map((r) => r.target_id))];
    if (ids('role').length) for (const r of await this.db.rows<any>(`SELECT key, name FROM roles WHERE key = ANY($1::text[])`, [ids('role')])) m.set('role:' + r.key, r.name);
    if (ids('department').length) for (const r of await this.db.rows<any>(`SELECT id, name FROM departments WHERE id::text = ANY($1::text[])`, [ids('department')])) m.set('department:' + r.id, r.name);
    if (ids('user').length) for (const r of await this.db.rows<any>(`SELECT id, full_name FROM users WHERE id::text = ANY($1::text[])`, [ids('user')])) m.set('user:' + r.id, r.full_name);
    return m;
  }

  /** Replaces the rules on a folder. An empty list takes the rules off, so the folder follows whatever is above it. */
  async setRules(u: AuthUser, folderId: string, name: string, rules: { kind: 'role' | 'department' | 'user'; target_id: string; level: Level }[]) {
    await this.require(u, folderId, 'manage');
    const seen = new Set<string>(); const clean: typeof rules = [];
    for (const r of rules) {
      const k = r.kind + ':' + r.target_id; if (seen.has(k)) continue; seen.add(k);
      const ok = r.kind === 'role' ? await this.db.one(`SELECT 1 FROM roles WHERE key = $1`, [r.target_id]) : r.kind === 'department' ? await this.db.one(`SELECT 1 FROM departments WHERE id::text = $1`, [r.target_id]) : await this.db.one(`SELECT 1 FROM users WHERE id::text = $1`, [r.target_id]);
      if (!ok) throw new BadRequestException(`That ${r.kind} does not exist`);
      clean.push(r);
    }
    const before = await this.db.rows<any>(`SELECT kind, target_id, level FROM workspace_access WHERE folder_id = $1`, [folderId]);
    await this.db.query(`DELETE FROM workspace_access WHERE folder_id = $1`, [folderId]);
    for (const r of clean) await this.db.query(`INSERT INTO workspace_access (company_id, folder_id, folder_name, kind, target_id, level, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7)`, [this.db.companyId, folderId, name.slice(0, 200), r.kind, r.target_id, r.level, u.id]);
    await this.audit.record({ action: 'workspace.access_changed', entity: 'zoho_item', entityId: null, before, after: clean, meta: { folder: folderId, name } });
    return this.rules(u, folderId, name).catch(() => ({ folder_id: folderId, name, own: [], inherited_from: null, default_level: null, is_admin: this.isAdmin(u) }));
  }

  /** Every folder that has rules, for the administrator. */
  async overview() {
    const rows = await this.db.rows<any>(`SELECT folder_id, folder_name, kind, target_id, level FROM workspace_access ORDER BY folder_name, kind`);
    const names = await this.names(rows);
    const by = new Map<string, any>();
    for (const r of rows) { const f = by.get(r.folder_id) ?? { folder_id: r.folder_id, name: r.folder_name, rules: [] }; f.rules.push({ kind: r.kind, level: r.level, who: names.get(r.kind + ':' + r.target_id) ?? r.target_id }); by.set(r.folder_id, f); }
    return [...by.values()];
  }

  /** The roles, departments and people a rule can name. */
  async directory() {
    const [roles, departments, users] = await Promise.all([
      this.db.rows<any>(`SELECT key, name FROM roles ORDER BY name`), this.db.rows<any>(`SELECT id, name FROM departments ORDER BY name`), this.db.rows<any>(`SELECT id, full_name AS name FROM users WHERE status = 'active' ORDER BY full_name`)]);
    return { roles, departments, users };
  }
}
