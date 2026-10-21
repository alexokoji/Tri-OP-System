import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, OnModuleInit } from '@nestjs/common';
import { DbService } from '../../db/db.service';
import { AuditService } from '../../platform/audit/audit.service';
import { AuthUser } from '../../platform/auth/auth.types';
import { FilesService } from '../../platform/files/files.service';
import { NotificationsService, NotifyInput } from '../../platform/notifications/notifications.service';
import { PolicyService } from '../../platform/rbac/policy.service';
import { CxService } from '../cx/cx.service';
import { ProjectsService } from '../ops/projects.service';
import { TasksService } from '../ops/tasks.service';
import { channelName, csvLine, dmKey, dndActive, handlesIn, likePattern, Presence, presenceOf, preview } from './text';

const MAX_BODY = 4000;
const MAX_GROUP = 9;                                         // including the person starting it
const PAGE = 50;

export interface PostInput { body: string; parent_id?: string; mentions?: string[]; mention_all?: boolean; attachments?: { file_id?: string; name?: string; url?: string; size_bytes?: number; content_type?: string }[]; link?: { entity_type: 'task' | 'project' | 'ticket' | 'lead' | 'client' | 'sale'; entity_id: string } }

/**
 * Team chat: channels (public, private, direct, group) with threads, reactions, mentions, pins and shared records. Staff only.
 * Delivery is by request for now (cursor-based sync); live push is added with the frontend.
 */
@Injectable()
export class ChatService implements OnModuleInit {
  constructor(private db: DbService, private audit: AuditService, private notifications: NotificationsService, private policy: PolicyService, private tasks: TasksService, private projects: ProjectsService, private cx: CxService, private files: FilesService) {}

  onModuleInit() {
    // A file in a message can be opened by whoever can read that message
    this.files.registerOwner('chat_message', async (user, id) => { try { await this.message(user, id, 'read'); return true; } catch { return false; } });
  }

  private isManager = (u: AuthUser) => this.policy.can(u, 'chat', 'manage');
  private canAnnounce = (u: AuthUser) => this.policy.can(u, 'chat', 'announce');

  // ───────── Do not disturb (CHAT-06) ─────────

  private async offset(): Promise<number> {
    return Number(((await this.db.one(`SELECT settings FROM companies WHERE id = $1`, [this.db.companyId]))?.settings as any)?.utc_offset_minutes ?? 60);
  }

  /** The people among these whose do-not-disturb is in force right now. */
  async sleeping(ids: string[]): Promise<Set<string>> {
    if (!ids.length) return new Set();
    const rows = await this.db.rows<any>(`SELECT user_id, enabled, until, quiet_from, quiet_to FROM chat_dnd WHERE user_id = ANY($1::uuid[])`, [ids]);
    if (!rows.length) return new Set();
    const off = await this.offset(), now = new Date();
    return new Set(rows.filter((r) => dndActive(r, now, off)).map((r) => r.user_id as string));
  }

  /** Chat notifications go through here: people on do-not-disturb are not notified (their unread counts still build up in the app). */
  private async quietly(userIds: (string | null | undefined)[], n: NotifyInput) {
    const wanted = [...new Set(userIds.filter((x): x is string => !!x))];
    if (!wanted.length) return;
    const asleep = await this.sleeping(wanted);
    await this.notifications.notify(wanted.filter((x) => !asleep.has(x)), n);
  }

  async getDnd(user: AuthUser) {
    const r = await this.db.one<any>(`SELECT enabled, until, quiet_from, quiet_to FROM chat_dnd WHERE user_id = $1`, [user.id]);
    const row = r ?? { enabled: false, until: null, quiet_from: null, quiet_to: null };
    return { ...row, active: dndActive(row, new Date(), await this.offset()) };
  }

  /** Switches do-not-disturb on or off, optionally until a time (or for some minutes), and keeps an optional daily quiet window. */
  async setDnd(user: AuthUser, i: { enabled: boolean; until?: string | null; minutes?: number; quiet_from?: string | null; quiet_to?: string | null }) {
    const cur = await this.db.one<any>(`SELECT * FROM chat_dnd WHERE user_id = $1`, [user.id]);
    let until: string | null = null;
    if (i.enabled) {
      if (i.minutes) until = new Date(Date.now() + i.minutes * 60000).toISOString();
      else if (i.until) {
        if (new Date(i.until).getTime() <= Date.now()) throw new BadRequestException('Choose a time in the future, or leave it blank to stay on until you switch it off');
        until = new Date(i.until).toISOString();
      }
    }
    const from = i.quiet_from === undefined ? cur?.quiet_from ?? null : i.quiet_from, to = i.quiet_to === undefined ? cur?.quiet_to ?? null : i.quiet_to;
    if ((from === null) !== (to === null)) throw new BadRequestException('Give both the start and the end of the daily quiet hours, or neither');
    await this.db.query(
      `INSERT INTO chat_dnd (user_id, company_id, enabled, until, quiet_from, quiet_to, updated_at) VALUES ($1,$2,$3,$4,$5,$6,now())
       ON CONFLICT (user_id) DO UPDATE SET enabled = EXCLUDED.enabled, until = EXCLUDED.until, quiet_from = EXCLUDED.quiet_from, quiet_to = EXCLUDED.quiet_to, updated_at = now()`,
      [user.id, this.db.companyId, i.enabled, until, from, to]);
    return this.getDnd(user);
  }

  // ───────── Standing channels, kept in step with the org chart ─────────

  async ensureSystemChannels() {
    const make = async (key: string, name: string, topic: string, policy: string) => {
      if (await this.db.one(`SELECT 1 FROM chat_channels WHERE system_key = $1`, [key])) return;
      await this.db.query(`INSERT INTO chat_channels (company_id, kind, name, topic, system_key, post_policy) VALUES ($1,'public',$2,$3,$4,$5)`, [this.db.companyId, name, topic, key, policy]);
    };
    await make('general', 'general', 'Everyone at Triconna', 'everyone');
    await make('announcements', 'announcements', 'Company announcements. Only management can post; anyone can reply in a thread.', 'management');
  }

  private async ensureDepartmentChannel(d: { id: string; name: string; head_user_id: string | null }) {
    let ch = await this.db.one(`SELECT id FROM chat_channels WHERE department_id = $1`, [d.id]);
    if (!ch) {
      let name = `${d.name} team`;
      if (await this.db.one(`SELECT 1 FROM chat_channels WHERE lower(name) = lower($1) AND kind IN ('public', 'private') AND archived_at IS NULL`, [name])) name = `${d.name} department`;
      ch = await this.db.one(`INSERT INTO chat_channels (company_id, kind, name, topic, department_id) VALUES ($1,'private',$2,$3,$4) RETURNING id`, [this.db.companyId, name, `The ${d.name} department`, d.id]);
    }
    return ch!.id as string;
  }

  /** Puts everyone in the standing channels they belong in and takes out those who no longer belong (leavers, people who changed department). */
  async syncMemberships(): Promise<{ added: number; removed: number }> {
    await this.ensureSystemChannels();
    for (const d of await this.db.rows<any>(`SELECT d.id, d.name, d.head_user_id FROM departments d WHERE EXISTS (SELECT 1 FROM users u WHERE u.department_id = d.id AND u.status = 'active')`)) await this.ensureDepartmentChannel(d);
    const added = (await this.db.query(
      `INSERT INTO chat_members (channel_id, user_id, company_id, auto)
       SELECT c.id, u.id, $1, true FROM chat_channels c JOIN users u ON u.status = 'active' AND (c.system_key IS NOT NULL OR c.department_id = u.department_id)
        WHERE (c.system_key IS NOT NULL OR c.department_id IS NOT NULL) ON CONFLICT DO NOTHING`, [this.db.companyId])).rowCount ?? 0;
    await this.db.query(`UPDATE chat_members m SET role = 'admin' FROM chat_channels c JOIN departments d ON d.id = c.department_id WHERE m.channel_id = c.id AND m.user_id = d.head_user_id`);
    const gone = (await this.db.query(`DELETE FROM chat_members m USING users u WHERE u.id = m.user_id AND u.status <> 'active'`)).rowCount ?? 0;
    const moved = (await this.db.query(
      `DELETE FROM chat_members m USING chat_channels c, users u WHERE m.channel_id = c.id AND u.id = m.user_id AND c.department_id IS NOT NULL AND m.auto AND u.department_id IS DISTINCT FROM c.department_id`)).rowCount ?? 0;
    return { added, removed: gone + moved };
  }

  /** The cheap version, run when someone opens chat, so a new colleague finds their channels straight away. */
  private async syncUser(user: AuthUser) {
    await this.ensureSystemChannels();
    await this.db.query(`INSERT INTO chat_members (channel_id, user_id, company_id, auto) SELECT id, $1, $2, true FROM chat_channels WHERE system_key IS NOT NULL ON CONFLICT DO NOTHING`, [user.id, this.db.companyId]);
    if (user.departmentId) {
      const d = await this.db.one(`SELECT id, name, head_user_id FROM departments WHERE id = $1`, [user.departmentId]);
      if (d) {
        const id = await this.ensureDepartmentChannel(d);
        await this.db.query(`INSERT INTO chat_members (channel_id, user_id, company_id, auto, role) VALUES ($1,$2,$3,true,$4) ON CONFLICT DO NOTHING`, [id, user.id, this.db.companyId, d.head_user_id === user.id ? 'admin' : 'member']);
      }
    }
  }

  // ───────── Access ─────────

  private async load(id: string) {
    const c = await this.db.one(`SELECT * FROM chat_channels WHERE id = $1`, [id]);
    if (!c) throw new NotFoundException('Channel not found');
    return c;
  }

  /** Public channels can be read by any colleague; everything else only by its members. Hidden channels simply do not exist for outsiders. */
  private async access(user: AuthUser, id: string, need: 'read' | 'post' | 'admin') {
    const c = await this.load(id);
    const m = await this.db.one(`SELECT * FROM chat_members WHERE channel_id = $1 AND user_id = $2`, [id, user.id]);
    if (!m && c.kind !== 'public' && !(need === 'admin' && this.isManager(user) && c.kind === 'private')) throw new NotFoundException('Channel not found');
    if (need === 'admin') {
      const admin = m?.role === 'admin' || (this.isManager(user) && (c.kind === 'public' || c.kind === 'private')) || (c.system_key === 'announcements' && this.canAnnounce(user));       // management runs the announcement board
      if (!admin || c.kind === 'dm') throw new ForbiddenException('Only a channel admin can do that');
    }
    if (need === 'post' && c.archived_at) throw new ConflictException('This channel is archived');
    return { c, m };
  }

  private async join(userId: string, channelId: string, role = 'member', auto = false) {
    await this.db.query(`INSERT INTO chat_members (channel_id, user_id, company_id, role, auto) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`, [channelId, userId, this.db.companyId, role, auto]);
  }

  // ───────── Channels ─────────

  async listChannels(user: AuthUser) {
    await this.syncUser(user);
    const mine = await this.db.rows<any>(
      `SELECT c.id, c.kind, c.name, c.topic, c.system_key, c.department_id, c.post_policy, c.retention_days, c.created_at, m.role, m.muted, m.last_read_seq,
              (SELECT count(*)::int FROM chat_messages x WHERE x.channel_id = c.id AND x.seq > m.last_read_seq AND x.author_id <> $1 AND x.deleted_at IS NULL) AS unread,
              (SELECT count(*)::int FROM chat_messages x JOIN chat_mentions mm ON mm.message_id = x.id AND mm.user_id = $1 WHERE x.channel_id = c.id AND x.seq > m.last_read_seq AND x.deleted_at IS NULL) AS unread_mentions,
              (SELECT max(seq) FROM chat_messages x WHERE x.channel_id = c.id) AS last_seq,
              (SELECT count(*)::int FROM chat_members z WHERE z.channel_id = c.id) AS members
         FROM chat_channels c JOIN chat_members m ON m.channel_id = c.id AND m.user_id = $1 WHERE c.archived_at IS NULL ORDER BY last_seq DESC NULLS LAST, c.name`, [user.id]);
    const people = mine.filter((c) => c.kind === 'dm' || c.kind === 'group').map((c) => c.id);
    const names = people.length ? await this.db.rows<any>(`SELECT m.channel_id, u.id, u.full_name FROM chat_members m JOIN users u ON u.id = m.user_id WHERE m.channel_id = ANY($1::uuid[]) AND u.id <> $2 ORDER BY u.full_name`, [people, user.id]) : [];
    return mine.map((c) => {
      const others = names.filter((n) => n.channel_id === c.id);
      return { ...c, last_seq: c.last_seq === null ? null : Number(c.last_seq), last_read_seq: Number(c.last_read_seq), ...(others.length ? { name: c.name ?? others.map((o) => o.full_name).join(', '), participants: others.map((o) => ({ id: o.id, name: o.full_name })) } : {}) };
    });
  }

  /** Public channels the person has not joined. */
  async discover(user: AuthUser) {
    return this.db.rows(`SELECT c.id, c.name, c.topic, (SELECT count(*)::int FROM chat_members z WHERE z.channel_id = c.id) AS members FROM chat_channels c
      WHERE c.kind = 'public' AND c.archived_at IS NULL AND NOT EXISTS (SELECT 1 FROM chat_members m WHERE m.channel_id = c.id AND m.user_id = $1) ORDER BY c.name`, [user.id]);
  }

  private async activeUsers(ids: string[]): Promise<{ id: string; full_name: string }[]> {
    if (!ids.length) return [];
    const found = await this.db.rows<{ id: string; full_name: string }>(`SELECT id, full_name FROM users WHERE status = 'active' AND id = ANY($1::uuid[])`, [ids]);
    if (found.length !== new Set(ids).size) throw new BadRequestException('Everyone in a chat must be an active member of staff');
    return found;
  }

  async createChannel(user: AuthUser, i: { kind: 'public' | 'private'; name: string; topic?: string; member_ids?: string[] }) {
    const name = channelName(i.name);
    if (name.length < 2) throw new BadRequestException('Give the channel a name of at least two letters or digits');
    if (await this.db.one(`SELECT 1 FROM chat_channels WHERE lower(name) = $1 AND kind IN ('public', 'private') AND archived_at IS NULL`, [name])) throw new ConflictException(`There is already a channel called ${name}`);
    const members = await this.activeUsers([...new Set(i.member_ids ?? [])].filter((x) => x !== user.id));
    const c = await this.db.one(`INSERT INTO chat_channels (company_id, kind, name, topic, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING *`, [this.db.companyId, i.kind, name, i.topic ?? null, user.id]);
    await this.join(user.id, c.id, 'admin');
    for (const m of members) await this.join(m.id, c.id);
    await this.audit.record({ action: 'chat.channel_created', entity: 'chat_channel', entityId: c.id, after: { name, kind: i.kind, members: members.length + 1 } });
    if (members.length) await this.quietly(members.map((m) => m.id), { type: 'chat.added', title: `${user.fullName} added you to #${name}`, link: { channel_id: c.id } });
    return c;
  }

  /** A direct conversation with one person (always the same one), or a group chat with up to eight others. */
  async openConversation(user: AuthUser, userIds: string[]) {
    const others = [...new Set(userIds)].filter((x) => x !== user.id);
    if (!others.length) throw new BadRequestException('Choose at least one other person');
    if (others.length + 1 > MAX_GROUP) throw new BadRequestException(`A group chat has at most ${MAX_GROUP} people; make a channel for more`);
    await this.activeUsers(others);
    if (others.length === 1) {
      const key = dmKey(user.id, others[0]);
      let c = await this.db.one(`SELECT * FROM chat_channels WHERE dm_key = $1`, [key]);
      if (!c) {
        c = await this.db.one(`INSERT INTO chat_channels (company_id, kind, dm_key, created_by) VALUES ($1,'dm',$2,$3) RETURNING *`, [this.db.companyId, key, user.id]);
        await this.join(user.id, c.id); await this.join(others[0], c.id);
      }
      return c;
    }
    const c = await this.db.one(`INSERT INTO chat_channels (company_id, kind, created_by) VALUES ($1,'group',$2) RETURNING *`, [this.db.companyId, user.id]);
    await this.join(user.id, c.id, 'admin');
    for (const o of others) await this.join(o, c.id);
    return c;
  }

  async getChannel(user: AuthUser, id: string) {
    const { c, m } = await this.access(user, id, 'read');
    const members = await this.db.rows(`SELECT u.id, u.full_name AS name, m.role FROM chat_members m JOIN users u ON u.id = m.user_id WHERE m.channel_id = $1 ORDER BY u.full_name`, [id]);
    return { ...c, member: !!m, my_role: m?.role ?? null, muted: m?.muted ?? false, members, can_post: !c.archived_at && (c.post_policy !== 'management' || this.canAnnounce(user)) };
  }

  async updateChannel(user: AuthUser, id: string, patch: { name?: string; topic?: string; retention_days?: number | null }) {
    const { c } = await this.access(user, id, 'admin');
    if (patch.name !== undefined) {
      if (c.system_key || c.department_id) throw new BadRequestException('A standing channel cannot be renamed');
      if (c.kind === 'group') throw new BadRequestException('Group chats have no name');
      const name = channelName(patch.name);
      if (name.length < 2) throw new BadRequestException('Give the channel a name of at least two letters or digits');
      if (await this.db.one(`SELECT 1 FROM chat_channels WHERE lower(name) = $1 AND kind IN ('public', 'private') AND archived_at IS NULL AND id <> $2`, [name, id])) throw new ConflictException(`There is already a channel called ${name}`);
      patch.name = name;
    }
    if (patch.retention_days !== undefined && !this.isManager(user)) throw new ForbiddenException('Only chat administrators set retention');
    const row = await this.db.one(
      `UPDATE chat_channels SET name = coalesce($2, name), topic = coalesce($3, topic), retention_days = CASE WHEN $4::boolean THEN $5::int ELSE retention_days END WHERE id = $1 RETURNING *`,
      [id, patch.name ?? null, patch.topic ?? null, patch.retention_days !== undefined, patch.retention_days ?? null]);
    await this.audit.record({ action: 'chat.channel_updated', entity: 'chat_channel', entityId: id, before: { name: c.name, topic: c.topic, retention_days: c.retention_days }, after: { name: row.name, topic: row.topic, retention_days: row.retention_days } });
    return row;
  }

  async setArchived(user: AuthUser, id: string, archived: boolean) {
    const { c } = await this.access(user, id, 'admin');
    if (c.system_key || c.department_id) throw new BadRequestException('A standing channel cannot be archived');
    if (archived === !!c.archived_at) throw new ConflictException(archived ? 'Already archived' : 'Not archived');
    const row = await this.db.one(`UPDATE chat_channels SET archived_at = $2 WHERE id = $1 RETURNING *`, [id, archived ? new Date().toISOString() : null]);
    await this.audit.record({ action: archived ? 'chat.channel_archived' : 'chat.channel_restored', entity: 'chat_channel', entityId: id });
    return row;
  }

  async joinChannel(user: AuthUser, id: string) {
    const c = await this.load(id);
    if (c.kind !== 'public') throw new NotFoundException('Channel not found');
    if (c.archived_at) throw new ConflictException('This channel is archived');
    await this.join(user.id, id);
    return { joined: true };
  }

  async addMembers(user: AuthUser, id: string, userIds: string[]) {
    const { c } = await this.access(user, id, 'admin');
    if (c.kind === 'group') throw new BadRequestException('Start a new group chat to include someone else');
    const people = await this.activeUsers([...new Set(userIds)]);
    let added = 0;
    for (const p of people) added += (await this.db.query(`INSERT INTO chat_members (channel_id, user_id, company_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [id, p.id, this.db.companyId])).rowCount ?? 0;
    await this.quietly(people.map((p) => p.id).filter((x) => x !== user.id), { type: 'chat.added', title: `${user.fullName} added you to #${c.name}`, link: { channel_id: id } });
    await this.audit.record({ action: 'chat.members_added', entity: 'chat_channel', entityId: id, meta: { added } });
    return { added };
  }

  /** Leaving, or an admin removing someone. People placed by the org chart stay until the org chart says otherwise. */
  async removeMember(user: AuthUser, id: string, targetId: string) {
    const c = await this.load(id);
    if (c.kind === 'dm') throw new BadRequestException('A direct conversation cannot be left');
    if (targetId !== user.id) await this.access(user, id, 'admin'); else await this.access(user, id, 'read');
    const m = await this.db.one(`SELECT * FROM chat_members WHERE channel_id = $1 AND user_id = $2`, [id, targetId]);
    if (!m) throw new NotFoundException('That person is not in the channel');
    if (m.auto && (c.system_key || c.department_id)) throw new BadRequestException('Everyone belongs to this channel through the organisation chart');
    if (m.role === 'admin' && !this.isManager(user) && (await this.db.one<{ n: number }>(`SELECT count(*)::int AS n FROM chat_members WHERE channel_id = $1 AND role = 'admin'`, [id]))!.n <= 1) throw new ConflictException('Make someone else an admin before the last admin leaves');
    await this.db.query(`DELETE FROM chat_members WHERE channel_id = $1 AND user_id = $2`, [id, targetId]);
    await this.audit.record({ action: targetId === user.id ? 'chat.left' : 'chat.member_removed', entity: 'chat_channel', entityId: id, meta: { user_id: targetId } });
    return { removed: true };
  }

  async setRole(user: AuthUser, id: string, targetId: string, role: 'member' | 'admin') {
    await this.access(user, id, 'admin');
    const r = await this.db.query(`UPDATE chat_members SET role = $3 WHERE channel_id = $1 AND user_id = $2`, [id, targetId, role]);
    if (!r.rowCount) throw new NotFoundException('That person is not in the channel');
    return { role };
  }

  async setMuted(user: AuthUser, id: string, muted: boolean) {
    const r = await this.db.query(`UPDATE chat_members SET muted = $3 WHERE channel_id = $1 AND user_id = $2`, [id, user.id, muted]);
    if (!r.rowCount) throw new NotFoundException('You are not in that channel');
    return { muted };
  }

  async markRead(user: AuthUser, id: string, upTo?: number) {
    const { m } = await this.access(user, id, 'read');
    if (!m) return { last_read_seq: 0 };
    const latest = Number((await this.db.one<{ s: string | null }>(`SELECT max(seq) AS s FROM chat_messages WHERE channel_id = $1`, [id]))!.s ?? 0);
    const to = Math.min(upTo ?? latest, latest);
    await this.db.query(`UPDATE chat_members SET last_read_seq = greatest(last_read_seq, $3) WHERE channel_id = $1 AND user_id = $2`, [id, user.id, to]);
    return { last_read_seq: Math.max(to, Number(m.last_read_seq)) };
  }

  // ───────── Messages ─────────

  private async hydrate(rows: any[], me: string) {
    if (!rows.length) return [];
    const ids = rows.map((r) => r.id);
    const [authors, mentions, reactions, attachments, links, replies] = await Promise.all([
      this.db.rows<any>(`SELECT id, full_name FROM users WHERE id = ANY($1::uuid[])`, [[...new Set(rows.map((r) => r.author_id))]]),
      this.db.rows<any>(`SELECT mm.message_id, u.id, u.full_name FROM chat_mentions mm JOIN users u ON u.id = mm.user_id WHERE mm.message_id = ANY($1::uuid[])`, [ids]),
      this.db.rows<any>(`SELECT message_id, emoji, count(*)::int AS n, bool_or(user_id = $2) AS mine FROM chat_reactions WHERE message_id = ANY($1::uuid[]) GROUP BY message_id, emoji ORDER BY min(at)`, [ids, me]),
      this.db.rows<any>(`SELECT id, message_id, name, url, size_bytes, content_type FROM chat_attachments WHERE message_id = ANY($1::uuid[])`, [ids]),
      this.db.rows<any>(`SELECT message_id, entity_type, entity_id, label FROM chat_links WHERE message_id = ANY($1::uuid[])`, [ids]),
      this.db.rows<any>(`SELECT parent_id, count(*)::int AS n, max(created_at) AS last_at FROM chat_messages WHERE parent_id = ANY($1::uuid[]) AND deleted_at IS NULL GROUP BY parent_id`, [ids]),
    ]);
    return rows.map((r) => {
      const deleted = !!r.deleted_at, rep = replies.find((x) => x.parent_id === r.id);
      return {
        id: r.id, seq: Number(r.seq), channel_id: r.channel_id, parent_id: r.parent_id, kind: r.kind, created_at: r.created_at, edited_at: r.edited_at, pinned: !!r.pinned_at,
        author: { id: r.author_id, name: r.source_author ?? authors.find((a) => a.id === r.author_id)?.full_name ?? 'Former colleague' },
        ...(r.source ? { imported: r.source, imported_author: r.source_author ?? null } : {}),
        deleted, body: deleted ? null : r.body, mention_all: deleted ? false : r.mention_all,
        mentions: deleted ? [] : mentions.filter((x) => x.message_id === r.id).map((x) => ({ id: x.id, name: x.full_name })),
        reactions: deleted ? [] : reactions.filter((x) => x.message_id === r.id).map((x) => ({ emoji: x.emoji, count: x.n, mine: x.mine })),
        attachments: deleted ? [] : attachments.filter((x) => x.message_id === r.id).map(({ message_id, ...a }) => ({ ...a, download_url: this.files.link(a.url) })),
        links: deleted ? [] : links.filter((x) => x.message_id === r.id).map(({ message_id, ...l }) => l),
        reply_count: rep?.n ?? 0, last_reply_at: rep?.last_at ?? null,
      };
    });
  }

  private async resolveLink(user: AuthUser, l: NonNullable<PostInput['link']>): Promise<string> {
    switch (l.entity_type) {
      case 'task': return (await this.tasks.requireTask(user, l.entity_id)).title;
      case 'project': return (await this.projects.requireProject(user, l.entity_id)).name;
      case 'ticket': { const t = await this.cx.visible(user, l.entity_id, 'view'); return `${t.ticket_no}: ${t.subject}`; }
      case 'client': {
        this.policy.require(user, 'crm', 'view');
        const c = await this.db.one(`SELECT name FROM clients WHERE id = $1`, [l.entity_id]);
        if (!c) throw new NotFoundException('Client not found');
        return c.name;
      }
      case 'sale': {
        const sc = this.policy.scopeSql(user, this.policy.require(user, 'crm', 'view'), 's.officer_id', 2);
        const sale = await this.db.one(`SELECT s.sale_no, c.name AS client FROM sales s JOIN clients c ON c.id = s.client_id WHERE s.id = $1 AND ${sc.sql}`, [l.entity_id, ...sc.params]);
        if (!sale) throw new NotFoundException('Sale not found');
        return `${sale.sale_no} · ${sale.client}`;
      }
      case 'lead': {
        const sc = this.policy.scopeSql(user, this.policy.require(user, 'crm', 'view'), 'l.assigned_to', 2);
        const lead = await this.db.one(`SELECT l.name FROM leads l WHERE l.id = $1 AND (${sc.sql}${this.policy.can(user, 'crm', 'assign') ? ' OR l.assigned_to IS NULL' : ''})`, [l.entity_id, ...sc.params]);
        if (!lead) throw new NotFoundException('Lead not found');
        return lead.name;
      }
    }
  }

  async post(user: AuthUser, channelId: string, i: PostInput) {
    const { c, m } = await this.access(user, channelId, 'post');
    const body = (i.body ?? '').trim();
    if (!body) throw new BadRequestException('A message cannot be empty');
    if (body.length > MAX_BODY) throw new BadRequestException(`A message is at most ${MAX_BODY} characters`);
    let parent: any = null;
    if (i.parent_id) {
      parent = await this.db.one(`SELECT * FROM chat_messages WHERE id = $1 AND channel_id = $2`, [i.parent_id, channelId]);
      if (!parent) throw new NotFoundException('The message you are replying to was not found in this channel');
      if (parent.parent_id) throw new BadRequestException('Reply to the first message of the thread');
      if (parent.deleted_at) throw new ConflictException('That message was deleted');
    } else if (c.post_policy === 'management' && !this.canAnnounce(user)) throw new ForbiddenException('Only management can post here. You can reply in a thread.');
    if (i.mention_all && (c.kind === 'dm' || c.kind === 'group' || !(m?.role === 'admin' || this.canAnnounce(user)))) throw new ForbiddenException('Only a channel admin or management can notify everyone in a channel');
    if (!m) await this.join(user.id, channelId);          // posting in a public channel joins it
    const label = i.link ? await this.resolveLink(user, i.link) : null;
    const wanted = new Set(i.mentions ?? []);
    const handles = handlesIn(body);
    if (handles.length) for (const r of await this.db.rows<{ id: string }>(`SELECT id FROM users WHERE status = 'active' AND lower(split_part(email, '@', 1)) = ANY($1::text[])`, [handles])) wanted.add(r.id);
    wanted.delete(user.id);
    const members = new Map((await this.db.rows<any>(`SELECT m.user_id, m.muted, u.full_name FROM chat_members m JOIN users u ON u.id = m.user_id WHERE m.channel_id = $1`, [channelId])).map((x) => [x.user_id, x]));
    const mentioned = [...wanted].filter((x) => members.has(x));
    const msg = await this.db.one(`INSERT INTO chat_messages (company_id, channel_id, author_id, parent_id, body, mention_all) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [this.db.companyId, channelId, user.id, i.parent_id ?? null, body, !!i.mention_all]);
    for (const x of mentioned) await this.db.query(`INSERT INTO chat_mentions (message_id, user_id, company_id) VALUES ($1,$2,$3)`, [msg.id, x, this.db.companyId]);
    for (const a of (i.attachments ?? []).slice(0, 5)) {
      let name = a.name, url = a.url, size = a.size_bytes ?? null, type = a.content_type ?? null;
      if (a.file_id) {
        const f = await this.files.attach(`file:${a.file_id}`, 'chat_message', msg.id, user);
        name = f.name; url = `file:${a.file_id}`; size = f.size_bytes; type = f.content_type;
      } else if (!name || !url) throw new BadRequestException('An attachment needs an uploaded file or a name and link');
      await this.db.query(`INSERT INTO chat_attachments (company_id, message_id, name, url, size_bytes, content_type) VALUES ($1,$2,$3,$4,$5,$6)`, [this.db.companyId, msg.id, name, url, size, type]);
    }
    if (i.link) await this.db.query(`INSERT INTO chat_links (company_id, message_id, entity_type, entity_id, label) VALUES ($1,$2,$3,$4,$5)`, [this.db.companyId, msg.id, i.link.entity_type, i.link.entity_id, label]);
    await this.db.query(`UPDATE chat_members SET last_read_seq = greatest(last_read_seq, $3) WHERE channel_id = $1 AND user_id = $2`, [channelId, user.id, msg.seq]);

    const link = { channel_id: channelId, message_id: msg.id, parent_id: msg.parent_id };
    const where = c.kind === 'dm' || c.kind === 'group' ? 'a direct message' : `#${c.name}`;
    const told = new Set<string>();
    const tell = async (ids: string[], type: string, title: string) => { const fresh = ids.filter((x) => !told.has(x)); fresh.forEach((x) => told.add(x)); await this.quietly(fresh, { type, title, body: preview(body), link }); };
    await tell(mentioned, 'chat.mention', `${user.fullName} mentioned you in ${where}`);
    if (i.mention_all) await tell([...members.keys()].filter((x) => x !== user.id && !members.get(x).muted), 'chat.mention_all', `${user.fullName} to everyone in #${c.name}`);
    if (c.kind === 'dm' || c.kind === 'group') await tell([...members.keys()].filter((x) => x !== user.id && !members.get(x).muted), 'chat.message', `${user.fullName}${c.kind === 'group' ? ' (group)' : ''}`);
    if (parent && parent.author_id !== user.id && members.has(parent.author_id) && !members.get(parent.author_id).muted) await tell([parent.author_id], 'chat.reply', `${user.fullName} replied to your message in ${where}`);
    return (await this.hydrate([msg], user.id))[0];
  }

  /** A page of a channel's messages, oldest first. Without a cursor it is the latest page; `before_seq` pages back, `after_seq` catches up. */
  async messages(user: AuthUser, channelId: string, q: { before_seq?: string; after_seq?: string; limit?: string; thread?: string }) {
    await this.access(user, channelId, 'read');
    const limit = Math.min(Math.max(parseInt(q.limit ?? '', 10) || PAGE, 1), 200);
    const before = q.before_seq ? Number(q.before_seq) : null, after = q.after_seq ? Number(q.after_seq) : null;
    if ((before !== null && !Number.isFinite(before)) || (after !== null && !Number.isFinite(after))) throw new BadRequestException('Cursors are message sequence numbers');
    const thread = q.thread ?? null;
    const asc = after !== null;
    const p: any[] = [channelId];
    const where = ['channel_id = $1'];
    if (thread) { p.push(thread); where.push(`(parent_id = $${p.length} OR id = $${p.length})`); }
    else if (!asc) where.push('parent_id IS NULL');          // the channel view shows first messages; catching up (after_seq) also brings thread replies
    if (before !== null) { p.push(before); where.push(`seq < $${p.length}`); }
    if (after !== null) { p.push(after); where.push(`seq > $${p.length}`); }
    const rows = await this.db.rows(`SELECT * FROM chat_messages WHERE ${where.join(' AND ')} ORDER BY seq ${asc ? 'ASC' : 'DESC'} LIMIT ${limit + 1}`, p);
    const more = rows.length > limit; const page = rows.slice(0, limit);
    if (!asc) page.reverse();
    return { data: await this.hydrate(page, user.id), has_more: more };
  }

  private async message(user: AuthUser, id: string, need: 'read' | 'post' = 'read') {
    const msg = await this.db.one(`SELECT * FROM chat_messages WHERE id = $1`, [id]);
    if (!msg) throw new NotFoundException('Message not found');
    const a = await this.access(user, msg.channel_id, need);
    return { msg, ...a };
  }

  async pins(user: AuthUser, channelId: string) {
    await this.access(user, channelId, 'read');
    return this.hydrate(await this.db.rows(`SELECT * FROM chat_messages WHERE channel_id = $1 AND pinned_at IS NOT NULL AND deleted_at IS NULL ORDER BY pinned_at DESC`, [channelId]), user.id);
  }

  async edit(user: AuthUser, id: string, i: { body: string; mentions?: string[] }) {
    const { msg, c } = await this.message(user, id, 'post');
    if (msg.author_id !== user.id || msg.source_author) throw new ForbiddenException('You can only edit your own messages');
    if (msg.deleted_at) throw new ConflictException('That message was deleted');
    if (msg.kind === 'system') throw new BadRequestException('System messages cannot be edited');
    const body = (i.body ?? '').trim();
    if (!body || body.length > MAX_BODY) throw new BadRequestException(`A message is between 1 and ${MAX_BODY} characters`);
    if (body === msg.body) return (await this.hydrate([msg], user.id))[0];
    await this.db.query(`INSERT INTO chat_message_edits (company_id, message_id, body, edited_by) VALUES ($1,$2,$3,$4)`, [this.db.companyId, id, msg.body, user.id]);
    const row = await this.db.one(`UPDATE chat_messages SET body = $2, edited_at = now() WHERE id = $1 RETURNING *`, [id, body]);
    const wanted = new Set(i.mentions ?? []); wanted.delete(user.id);
    const handles = handlesIn(body);
    if (handles.length) for (const r of await this.db.rows<{ id: string }>(`SELECT id FROM users WHERE status = 'active' AND lower(split_part(email, '@', 1)) = ANY($1::text[])`, [handles])) wanted.add(r.id);
    const members = new Set((await this.db.rows<{ user_id: string }>(`SELECT user_id FROM chat_members WHERE channel_id = $1`, [c.id])).map((x) => x.user_id));
    const had = new Set((await this.db.rows<{ user_id: string }>(`SELECT user_id FROM chat_mentions WHERE message_id = $1`, [id])).map((x) => x.user_id));
    const now = [...wanted].filter((x) => members.has(x));
    await this.db.query(`DELETE FROM chat_mentions WHERE message_id = $1`, [id]);
    for (const x of now) await this.db.query(`INSERT INTO chat_mentions (message_id, user_id, company_id) VALUES ($1,$2,$3)`, [id, x, this.db.companyId]);
    await this.quietly(now.filter((x) => !had.has(x)), { type: 'chat.mention', title: `${user.fullName} mentioned you in ${c.name ? '#' + c.name : 'a direct message'}`, body: preview(body), link: { channel_id: c.id, message_id: id } });
    return (await this.hydrate([row], user.id))[0];
  }

  /** The author, a channel admin or a chat administrator may remove a message. It stays as a gap so threads still make sense. */
  async remove(user: AuthUser, id: string) {
    const { msg, c, m } = await this.message(user, id, 'read');
    if (msg.deleted_at) throw new ConflictException('Already deleted');
    const own = msg.author_id === user.id;
    if (!own && !(m?.role === 'admin' && c.kind !== 'dm') && !(this.isManager(user) && (c.kind === 'public' || c.kind === 'private'))) throw new ForbiddenException('You can only delete your own messages');
    await this.db.query(`UPDATE chat_messages SET deleted_at = now(), deleted_by = $2, body = '', pinned_at = NULL WHERE id = $1`, [id, user.id]);
    for (const t of ['chat_mentions', 'chat_reactions', 'chat_attachments', 'chat_links']) await this.db.query(`DELETE FROM ${t} WHERE message_id = $1`, [id]);
    if (!own) await this.audit.record({ action: 'chat.message_removed', entity: 'chat_message', entityId: id, meta: { channel_id: c.id, author_id: msg.author_id } });
    return { deleted: true };
  }

  async react(user: AuthUser, id: string, emoji: string, on: boolean) {
    const { msg } = await this.message(user, id, 'read');
    if (msg.deleted_at) throw new ConflictException('That message was deleted');
    const e = emoji.trim();
    if (!e || [...e].length > 8) throw new BadRequestException('Use a single emoji');
    if (on) await this.db.query(`INSERT INTO chat_reactions (message_id, user_id, company_id, emoji) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`, [id, user.id, this.db.companyId, e]);
    else await this.db.query(`DELETE FROM chat_reactions WHERE message_id = $1 AND user_id = $2 AND emoji = $3`, [id, user.id, e]);
    return (await this.hydrate([msg], user.id))[0].reactions;
  }

  async pin(user: AuthUser, id: string, on: boolean) {
    const { msg, c } = await this.message(user, id, 'read');
    await this.access(user, c.id, 'admin');
    if (msg.parent_id) throw new BadRequestException('Only the first message of a thread can be pinned');
    if (msg.deleted_at) throw new ConflictException('That message was deleted');
    if (on && (await this.db.one<{ n: number }>(`SELECT count(*)::int AS n FROM chat_messages WHERE channel_id = $1 AND pinned_at IS NOT NULL`, [c.id]))!.n >= 20) throw new ConflictException('A channel can have at most 20 pinned messages');
    await this.db.query(`UPDATE chat_messages SET pinned_at = $2, pinned_by = $3 WHERE id = $1`, [id, on ? new Date().toISOString() : null, on ? user.id : null]);
    return { pinned: on };
  }

  /** Turns a message into a task for the person's own task list (or someone they may assign to), linked back to the conversation. */
  async toTask(user: AuthUser, id: string, i: { title?: string; assignee_id?: string; due_at?: string; project_id?: string }) {
    const { msg, c } = await this.message(user, id, 'read');
    if (msg.deleted_at) throw new ConflictException('That message was deleted');
    this.policy.require(user, 'tasks', 'create');
    const author = await this.db.one(`SELECT full_name FROM users WHERE id = $1`, [msg.author_id]);
    const title = (i.title ?? preview(msg.body, 80)).slice(0, 200);
    const task = await this.tasks.create({
      title, assignee_id: i.assignee_id, due_at: i.due_at, project_id: i.project_id, linked_type: 'chat_message', linked_id: msg.id,
      description: `From a chat message by ${author?.full_name ?? 'a colleague'} in ${c.name ? '#' + c.name : 'a direct message'}:\n\n${msg.body}`,
    }, user);
    if (!(c.archived_at) && (await this.db.one(`SELECT 1 FROM chat_members WHERE channel_id = $1 AND user_id = $2`, [c.id, user.id]))) {
      const root = msg.parent_id ?? msg.id;
      const sys = await this.db.one(`INSERT INTO chat_messages (company_id, channel_id, author_id, parent_id, kind, body) VALUES ($1,$2,$3,$4,'system',$5) RETURNING id`,
        [this.db.companyId, c.id, user.id, root, `${user.fullName} created a task from this message: ${task.title}`]);
      await this.db.query(`INSERT INTO chat_links (company_id, message_id, entity_type, entity_id, label) VALUES ($1,$2,'task',$3,$4)`, [this.db.companyId, sys.id, task.id, task.title]);
    }
    return task;
  }

  // ───────── Search, honouring membership ─────────

  async search(user: AuthUser, q: { q: string; channel_id?: string; author_id?: string; from?: string; to?: string; limit?: string }) {
    const text = (q.q ?? '').trim();
    if (text.length < 2) throw new BadRequestException('Search for at least two characters');
    const limit = Math.min(Math.max(parseInt(q.limit ?? '', 10) || 30, 1), 100);
    const rows = await this.db.rows<any>(
      `SELECT x.id, x.seq, x.channel_id, x.parent_id, x.body, x.created_at, c.kind, c.name AS channel, u.id AS author_id, u.full_name AS author
         FROM chat_messages x JOIN chat_channels c ON c.id = x.channel_id JOIN users u ON u.id = x.author_id
        WHERE x.deleted_at IS NULL AND x.kind = 'text' AND x.body ILIKE $2 ESCAPE '\\'
          AND (c.kind = 'public' OR EXISTS (SELECT 1 FROM chat_members m WHERE m.channel_id = c.id AND m.user_id = $1))
          AND ($3::uuid IS NULL OR x.channel_id = $3) AND ($4::uuid IS NULL OR x.author_id = $4) AND ($5::timestamptz IS NULL OR x.created_at >= $5) AND ($6::timestamptz IS NULL OR x.created_at < $6)
        ORDER BY x.seq DESC LIMIT ${limit}`, [user.id, likePattern(text), q.channel_id ?? null, q.author_id ?? null, q.from ?? null, q.to ?? null]);
    const dms = rows.filter((r) => r.kind === 'dm' || r.kind === 'group').map((r) => r.channel_id);
    const names = dms.length ? await this.db.rows<any>(`SELECT m.channel_id, u.full_name FROM chat_members m JOIN users u ON u.id = m.user_id WHERE m.channel_id = ANY($1::uuid[]) AND u.id <> $2`, [dms, user.id]) : [];
    return rows.map((r) => ({ ...r, seq: Number(r.seq), channel: r.channel ?? names.filter((n) => n.channel_id === r.channel_id).map((n) => n.full_name).join(', '), snippet: preview(r.body, 200) }));
  }

  // ───────── Presence ─────────

  async ping(user: AuthUser) {
    await this.db.query(`INSERT INTO chat_presence (user_id, company_id, last_seen_at) VALUES ($1,$2,now()) ON CONFLICT (user_id) DO UPDATE SET last_seen_at = now()`, [user.id, this.db.companyId]);
    return { ok: true };
  }

  async presence(ids: string[]): Promise<{ user_id: string; status: Presence; clocked_in: boolean | null; dnd: boolean }[]> {
    if (!ids.length) return [];
    const off = Number(((await this.db.one(`SELECT settings FROM companies WHERE id = $1`, [this.db.companyId]))?.settings as any)?.utc_offset_minutes ?? 60);
    const today = new Date(Date.now() + off * 60000).toISOString().slice(0, 10);
    const rows = await this.db.rows<any>(
      `SELECT u.id, p.last_seen_at, EXISTS (SELECT 1 FROM employees e WHERE e.user_id = u.id AND e.status <> 'exited') AS tracked,
              EXISTS (SELECT 1 FROM attendance_entries a WHERE a.user_id = u.id AND a.work_date = $2::date AND a.clock_out IS NULL) AS clocked_in
         FROM users u LEFT JOIN chat_presence p ON p.user_id = u.id WHERE u.status = 'active' AND u.id = ANY($1::uuid[])`, [ids, today]);
    const asleep = await this.sleeping(rows.map((r) => r.id));
    return rows.map((r) => ({ user_id: r.id, status: presenceOf({ tracked: r.tracked, clockedIn: r.clocked_in, lastSeen: r.last_seen_at ? new Date(r.last_seen_at) : null }), clocked_in: r.tracked ? r.clocked_in : null, dnd: asleep.has(r.id) }));
  }

  // ───────── Administration: export, retention, access ─────────

  async adminChannels() {
    return this.db.rows(
      `SELECT c.id, c.kind, c.name, c.system_key, c.department_id, c.retention_days, c.archived_at, c.created_at, (SELECT count(*)::int FROM chat_members m WHERE m.channel_id = c.id) AS members,
              (SELECT count(*)::int FROM chat_messages x WHERE x.channel_id = c.id) AS messages, (SELECT max(created_at) FROM chat_messages x WHERE x.channel_id = c.id) AS last_message_at
         FROM chat_channels c WHERE c.kind IN ('public', 'private') ORDER BY c.name`);
  }

  /** Direct and group conversations are private between their people and cannot be exported. Every export is recorded. */
  async exportChannel(user: AuthUser, id: string, format: 'json' | 'csv') {
    const c = await this.load(id);
    if (c.kind === 'dm' || c.kind === 'group') throw new ForbiddenException('Direct and group conversations cannot be exported');
    const rows = await this.db.rows<any>(
      `SELECT x.seq, x.id, x.parent_id, x.created_at, u.full_name AS author, x.kind, CASE WHEN x.deleted_at IS NULL THEN x.body ELSE NULL END AS body, x.edited_at, x.deleted_at
         FROM chat_messages x JOIN users u ON u.id = x.author_id WHERE x.channel_id = $1 ORDER BY x.seq`, [id]);
    await this.audit.record({ action: 'chat.exported', entity: 'chat_channel', entityId: id, meta: { messages: rows.length, format, by: user.id } });
    const channel = { id: c.id, name: c.name, kind: c.kind, topic: c.topic };
    if (format === 'csv') {
      const head = csvLine(['seq', 'time', 'author', 'in_reply_to', 'message', 'edited', 'deleted']);
      return { channel, format, filename: `chat-${c.name}.csv`, count: rows.length, content: [head, ...rows.map((r) => csvLine([r.seq, r.created_at, r.author, r.parent_id, r.body, r.edited_at, r.deleted_at]))].join('\n') };
    }
    return { channel, format, count: rows.length, messages: rows.map((r) => ({ ...r, seq: Number(r.seq) })) };
  }

  async setCompanyRetention(days: number | null, user: AuthUser) {
    await this.db.query(`UPDATE companies SET settings = settings || $2::jsonb WHERE id = $1`, [this.db.companyId, JSON.stringify({ chat_retention_days: days })]);
    await this.audit.record({ action: 'chat.retention_set', entity: 'company', entityId: this.db.companyId, after: { days }, meta: { by: user.id } });
    return { default_days: days };
  }

  /** Removes a leaver (or anyone) from every conversation at once. */
  async revokeAccess(user: AuthUser, userId: string) {
    const r = await this.db.query(`DELETE FROM chat_members WHERE user_id = $1`, [userId]);
    await this.audit.record({ action: 'chat.access_revoked', entity: 'user', entityId: userId, meta: { memberships: r.rowCount, by: user.id } });
    return { removed: r.rowCount ?? 0 };
  }

  // ───────── Scheduled work ─────────

  async runJobs(): Promise<{ added: number; removed: number; purged: number }> {
    const sync = await this.syncMemberships();
    const co = ((await this.db.one(`SELECT settings FROM companies WHERE id = $1`, [this.db.companyId]))?.settings ?? {}) as any;
    let purged = 0;
    for (const c of await this.db.rows<any>(`SELECT id, retention_days FROM chat_channels`)) {
      const days = c.retention_days ?? (co.chat_retention_days ? Number(co.chat_retention_days) : null);
      if (!days) continue;
      // A first message is removed only when nothing newer sits in its thread, and pinned messages are kept
      const n = (await this.db.query(
        `DELETE FROM chat_messages x WHERE x.channel_id = $1 AND x.created_at < now() - make_interval(days => $2::int) AND x.pinned_at IS NULL
            AND NOT EXISTS (SELECT 1 FROM chat_messages r WHERE r.parent_id = x.id AND r.created_at >= now() - make_interval(days => $2::int))`, [c.id, days])).rowCount ?? 0;
      if (n) { purged += n; await this.audit.record({ action: 'chat.retention_purge', entity: 'chat_channel', entityId: c.id, meta: { days, removed: n } }); }
    }
    return { ...sync, purged };
  }
}
