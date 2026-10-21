import { BadRequestException, ConflictException, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { DbService } from '../../db/db.service';
import { AuditService } from '../../platform/audit/audit.service';
import { AuthUser } from '../../platform/auth/auth.types';
import { FilesService } from '../../platform/files/files.service';
import { fileIdOf } from '../../platform/files/sniff';
import { emojiOf, openSlackExport, SlackChannel, SlackExport, SlackMessage } from './slack';
import { channelName } from './text';
import { readZip } from './zip';

const MAX_MESSAGES = 30000;
const MAX_BODY = 4000;

export interface ChannelChoice { id: string; as?: string }

/**
 * Importing Slack message history for chosen channels (CHAT-10). The administrator uploads Slack's export (a .zip) first, sees what is in
 * it and how its people match Tri-OP staff, then chooses channels. Each becomes a Tri-OP channel; messages keep their time, their threads
 * and their authors (people who cannot be matched keep their Slack name). Importing the same export again adds nothing twice.
 */
@Injectable()
export class SlackImportService {
  constructor(private db: DbService, private audit: AuditService, private files: FilesService) {}

  private async open(user: AuthUser, fileRef: string): Promise<SlackExport> {
    const id = fileIdOf(fileRef.startsWith('file:') ? fileRef : `file:${fileRef}`);
    if (!id) throw new BadRequestException('Upload the Slack export first, then give its file reference');
    const f = await this.files.download(user, id);
    try { return openSlackExport(readZip(f.data)); } catch (e: any) { throw new UnprocessableEntityException(e.message || 'The Slack export could not be read'); }
  }

  /** Who in the export is who in Tri-OP: by email, else by exactly the same name (when only one person has it). */
  private async matchPeople(ex: SlackExport, override: Record<string, string | null> = {}) {
    const staff = await this.db.rows<{ id: string; full_name: string; email: string }>(`SELECT id, full_name, lower(email) AS email FROM users WHERE status = 'active'`);
    const byEmail = new Map(staff.map((u) => [u.email, u]));
    const byName = new Map<string, typeof staff>();
    for (const u of staff) byName.set(u.full_name.trim().toLowerCase(), [...(byName.get(u.full_name.trim().toLowerCase()) ?? []), u]);
    const map = new Map<string, { id: string; name: string } | null>();
    for (const p of ex.users) {
      if (p.id in override) { const o = override[p.id]; const u = o ? staff.find((x) => x.id === o) : null; map.set(p.id, u ? { id: u.id, name: u.full_name } : null); continue; }
      const u = (p.email && byEmail.get(p.email)) || (byName.get(p.name.trim().toLowerCase())?.length === 1 ? byName.get(p.name.trim().toLowerCase())![0] : null);
      map.set(p.id, u ? { id: u.id, name: u.full_name } : null);
    }
    return map;
  }

  async preview(user: AuthUser, fileRef: string) {
    const ex = await this.open(user, fileRef);
    const people = await this.matchPeople(ex);
    const existing = await this.db.rows<{ name: string; kind: string; standing: boolean; messages: number; imported: boolean }>(
      `SELECT c.name, c.kind, (c.system_key IS NOT NULL OR c.department_id IS NOT NULL) AS standing, (SELECT count(*)::int FROM chat_messages m WHERE m.channel_id = c.id) AS messages, EXISTS (SELECT 1 FROM chat_imports i WHERE i.channel_id = c.id) AS imported FROM chat_channels c WHERE c.kind IN ('public', 'private') AND c.archived_at IS NULL`);
    const taken = new Map(existing.map((c) => [c.name.toLowerCase(), c]));
    return {
      channels: ex.channels.map((c) => {
        const name = channelName(c.name), t = taken.get(name);
        return { id: c.id, name: c.name, target_name: name, private: c.private, archived: c.archived, topic: c.topic || c.purpose, messages: c.messages, first: c.first, last: c.last,
          conflict: t && (t.standing || !(t.imported || t.messages === 0)) ? `There is already a channel called ${name}. Give the imported one another name.` : null, will_add_to_existing: !!t && !t.standing && (t.imported || t.messages === 0) };
      }),
      people: { total: ex.users.length, matched: [...people.values()].filter(Boolean).length, unmatched: ex.users.filter((u) => !people.get(u.id) && !u.bot).map((u) => ({ id: u.id, name: u.name })) },
    };
  }

  async import(user: AuthUser, fileRef: string, choices: ChannelChoice[], userMap?: Record<string, string | null>) {
    const ex = await this.open(user, fileRef);
    const people = await this.matchPeople(ex, userMap);
    const picks = choices.map((c) => ({ choice: c, ch: ex.channels.find((x) => x.id === c.id || x.name === c.id) }));
    const missing = picks.find((p) => !p.ch);
    if (missing) throw new NotFoundException(`The export has no channel ${missing.choice.id}`);
    const chosen = picks.map((p) => ({ ch: p.ch as SlackChannel, name: channelName(p.choice.as ?? (p.ch as SlackChannel).name) }));
    if (new Set(chosen.map((c) => c.name)).size !== chosen.length) throw new BadRequestException('Two channels would get the same name. Rename one of them.');
    if (chosen.some((c) => c.name.length < 2)) throw new BadRequestException('Give each channel a name of at least two letters or digits');
    const total = chosen.reduce((n, c) => n + c.ch.messages, 0);
    if (total > MAX_MESSAGES) throw new UnprocessableEntityException(`That is ${total} messages; at most ${MAX_MESSAGES} can be imported at once. Choose fewer channels.`);

    // Check every name before writing anything
    for (const c of chosen) {
      const t = await this.db.one<any>(`SELECT id, (system_key IS NOT NULL OR department_id IS NOT NULL) AS standing, (SELECT count(*)::int FROM chat_messages m WHERE m.channel_id = chat_channels.id) AS messages, EXISTS (SELECT 1 FROM chat_imports i WHERE i.channel_id = chat_channels.id) AS imported FROM chat_channels WHERE lower(name) = $1 AND kind IN ('public', 'private') AND archived_at IS NULL`, [c.name]);
      if (t && (t.standing || !(t.imported || t.messages === 0))) throw new ConflictException(`There is already a channel called ${c.name}. Give the imported one another name.`);
    }

    const co = await this.db.one(`SELECT settings FROM companies WHERE id = $1`, [this.db.companyId]);
    const retention = (co?.settings as any)?.chat_retention_days ? Number((co!.settings as any).chat_retention_days) : null;
    const results: any[] = [];
    for (const { ch, name } of chosen) results.push(await this.importChannel(user, ex, ch, name, people));

    // The export holds company messages: it is not kept once imported
    const id = fileIdOf(fileRef.startsWith('file:') ? fileRef : `file:${fileRef}`);
    if (id) await this.files.remove(user, id).catch(() => undefined);
    const retentionWarning = retention ? `Messages older than ${retention} days are removed by the company's retention setting, so older history will be cleared at the next retention run unless the retention is lengthened or switched off.` : null;
    return { channels: results, retention_warning: retentionWarning };
  }

  private async importChannel(user: AuthUser, ex: SlackExport, ch: SlackChannel, name: string, people: Map<string, { id: string; name: string } | null>) {
    let target = await this.db.one<any>(`SELECT * FROM chat_channels WHERE lower(name) = $1 AND kind IN ('public', 'private') AND archived_at IS NULL`, [name]);
    if (!target) {
      target = await this.db.one(`INSERT INTO chat_channels (company_id, kind, name, topic, created_by) VALUES ($1,$2,$3,$4,$5) RETURNING *`,
        [this.db.companyId, ch.private ? 'private' : 'public', name, (ch.topic || ch.purpose || `Imported from Slack #${ch.name}`).slice(0, 250), user.id]);
      await this.db.query(`INSERT INTO chat_members (channel_id, user_id, company_id, role) VALUES ($1,$2,$3,'admin') ON CONFLICT DO NOTHING`, [target.id, user.id, this.db.companyId]);
    }
    const messages = ex.messagesOf(ch);
    const ids = new Map<string, string>();                    // Slack ts -> our message id, for threads
    let added = 0, replies = 0, skipped = 0; const unmatched = new Set<string>(); const members = new Set<string>();
    const place = async (m: SlackMessage, parent: string | null) => {
      const who = m.user ? people.get(m.user) : null;
      if (!who) unmatched.add(m.user ?? m.author); else members.add(who.id);
      const body = m.text.length > MAX_BODY ? m.text.slice(0, MAX_BODY - 1) + '…' : m.text;
      const row = await this.db.one(
        `INSERT INTO chat_messages (company_id, channel_id, author_id, parent_id, body, created_at, source, source_author, source_ts) VALUES ($1,$2,$3,$4,$5,$6,'slack',$7,$8)
         ON CONFLICT (channel_id, source_ts) WHERE source_ts IS NOT NULL DO NOTHING RETURNING id`,
        [this.db.companyId, target.id, who?.id ?? user.id, parent, body, m.at.toISOString(), who ? null : m.author, m.ts]);
      if (!row) {
        skipped++;
        const prior = await this.db.one<{ id: string }>(`SELECT id FROM chat_messages WHERE channel_id = $1 AND source_ts = $2`, [target.id, m.ts]);
        if (prior) ids.set(m.ts, prior.id);
        return;
      }
      ids.set(m.ts, row.id);
      parent ? replies++ : added++;
      for (const r of m.reactions) {
        const emoji = emojiOf(r.name); if (!emoji) continue;
        for (const slackUser of r.users) { const u = people.get(slackUser); if (u) await this.db.query(`INSERT INTO chat_reactions (message_id, user_id, company_id, emoji) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`, [row.id, u.id, this.db.companyId, emoji]); }
      }
    };
    // First messages, then replies (so every reply finds its parent)
    for (const m of messages.filter((x) => !x.thread_ts)) await place(m, null);
    for (const m of messages.filter((x) => x.thread_ts)) await place(m, ids.get(m.thread_ts as string) ?? null);

    const latest = Number((await this.db.one<{ s: string | null }>(`SELECT max(seq) AS s FROM chat_messages WHERE channel_id = $1`, [target.id]))!.s ?? 0);
    for (const uid of members) await this.db.query(`INSERT INTO chat_members (channel_id, user_id, company_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [target.id, uid, this.db.companyId]);
    // History is not "unread": everyone in the channel starts caught up
    await this.db.query(`UPDATE chat_members SET last_read_seq = greatest(last_read_seq, $2) WHERE channel_id = $1`, [target.id, latest]);
    await this.db.query(`INSERT INTO chat_imports (company_id, channel_id, source_channel, messages, replies, skipped, unmatched_people, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [this.db.companyId, target.id, ch.name, added, replies, skipped, unmatched.size, user.id]);
    await this.audit.record({ action: 'chat.slack_imported', entity: 'chat_channel', entityId: target.id, meta: { slack_channel: ch.name, messages: added, replies, skipped, unmatched_people: unmatched.size, by: user.id } });
    return { slack_channel: ch.name, channel_id: target.id, channel: name, messages: added, replies, skipped, unmatched_people: unmatched.size };
  }
}
