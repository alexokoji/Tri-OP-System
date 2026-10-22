import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { DbService } from '../../db/db.service';
import { ChatService } from '../../modules/chat/chat.service';
import { AuditService } from '../audit/audit.service';
import { AuthUser } from '../auth/auth.types';
import { PolicyService } from '../rbac/policy.service';
import { GoogleMeet, parseMeetUrl } from './google';

export const MEET_NEW_URL = 'https://meet.google.com/new';
const STALE_HOURS = 4;

const CALL_COLS = `c.id, c.channel_id, c.message_id, c.end_message_id, c.mode, c.provider, c.meet_url, c.status, c.started_by, su.full_name AS started_by_name, c.started_at, c.ended_by, eu.full_name AS ended_by_name, c.ended_at, c.ended_reason`;

/**
 * Calls in chat (CHAT-09): a Google Meet link shared into a conversation as a call message. With Google Calendar credentials the link is
 * made for the person; without them they open meet.google.com/new, create the meeting and paste the link back. Everyone in the conversation
 * joins with one click; the start and the end are shown in the conversation.
 */
@Injectable()
export class CallsService {
  constructor(private db: DbService, private audit: AuditService, private chat: ChatService, private policy: PolicyService) {}

  /** Calls nobody ended are closed after a few hours, so a channel is never stuck with a call in progress. */
  private async expire(channelId?: string) {
    await this.db.query(
      `UPDATE chat_calls SET status = 'ended', ended_at = started_at + make_interval(hours => $2::int), ended_reason = 'timed_out' WHERE status = 'active' AND started_at < now() - make_interval(hours => $2::int) AND ($1::uuid IS NULL OR channel_id = $1)`, [channelId ?? null, STALE_HOURS]);
  }

  private async view(rows: any[], me: string) {
    if (!rows.length) return [];
    const joins = await this.db.rows<any>(`SELECT j.call_id, j.user_id, u.full_name, j.joined_at FROM chat_call_joins j JOIN users u ON u.id = j.user_id WHERE j.call_id = ANY($1::uuid[]) ORDER BY j.joined_at`, [rows.map((r) => r.id)]);
    return rows.map((r) => {
      const js = joins.filter((j) => j.call_id === r.id);
      const end = r.ended_at ? new Date(r.ended_at).getTime() : Date.now();
      return { ...r, joined: js.map((j) => ({ id: j.user_id, name: j.full_name })), join_count: js.length, joined_by_me: js.some((j) => j.user_id === me), duration_min: Math.max(0, Math.round((end - new Date(r.started_at).getTime()) / 60000)) };
    });
  }

  async list(user: AuthUser, channelId: string, limit = 40) {
    await this.chat.getChannel(user, channelId);
    await this.expire(channelId);
    const rows = await this.db.rows(`SELECT ${CALL_COLS} FROM chat_calls c JOIN users su ON su.id = c.started_by LEFT JOIN users eu ON eu.id = c.ended_by WHERE c.channel_id = $1 ORDER BY c.started_at DESC LIMIT ${Math.min(Math.max(limit, 1), 100)}`, [channelId]);
    return this.view(rows, user.id);
  }

  private async one(id: string, me: string) {
    const r = await this.db.one(`SELECT ${CALL_COLS} FROM chat_calls c JOIN users su ON su.id = c.started_by LEFT JOIN users eu ON eu.id = c.ended_by WHERE c.id = $1`, [id]);
    if (!r) throw new NotFoundException('Call not found');
    return (await this.view([r], me))[0];
  }

  /** What this server can do for a call: make the link itself, or send the person to Meet to make it. */
  config() {
    const auto = GoogleMeet.configured();
    return { auto_link: auto, missing: auto ? [] : GoogleMeet.missing(), create_url: MEET_NEW_URL };
  }

  /**
   * Starts a call in a channel or direct conversation. With `meet_url` the link was made by the person. Without it, the link is made through
   * Google Calendar if that is set up; otherwise the answer is `needs_link` with the address to open, and nothing is created yet.
   */
  async start(user: AuthUser, channelId: string, i: { mode?: 'video' | 'voice'; meet_url?: string }) {
    const ch = await this.chat.getChannel(user, channelId);
    if (!ch.can_post) throw new ForbiddenException(ch.archived_at ? 'This channel is archived' : 'You cannot post in this channel');
    await this.expire(channelId);
    const active = await this.db.one<any>(`SELECT id FROM chat_calls WHERE channel_id = $1 AND status = 'active'`, [channelId]);
    if (active) throw new ConflictException({ statusCode: 409, message: 'There is already a call in progress here. Join it instead.', call: await this.one(active.id, user.id) });
    const mode = i.mode ?? 'video';
    let url: string, provider: 'google' | 'manual', eventId: string | null = null;
    if (i.meet_url) { url = parseMeetUrl(i.meet_url).url; provider = 'manual'; }
    else if (GoogleMeet.configured()) {
      try {
        const made = await GoogleMeet.create(ch.kind === 'dm' || ch.kind === 'group' ? `Call with ${user.fullName}` : `#${ch.name} call`);
        url = made.url; eventId = made.eventId; provider = 'google';
      } catch (e: any) { throw new BadRequestException(`Google could not create the meeting: ${String(e?.message ?? e).slice(0, 200)}. Open ${MEET_NEW_URL}, start a meeting and paste its link here.`); }
    } else {
      return { needs_link: true, create_url: MEET_NEW_URL, message: 'Open Google Meet, start a new meeting, then paste its link here to share it.' };
    }
    const row = await this.db.attempt(() => this.db.one<{ id: string }>(
      `INSERT INTO chat_calls (company_id, channel_id, mode, provider, meet_url, calendar_event_id, started_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
      [this.db.companyId, channelId, mode, provider, url, eventId, user.id]));
    if (!row.ok) throw new ConflictException('There is already a call in progress here. Join it instead.');
    const callId = row.value!.id;
    const msg = await this.chat.post(user, channelId, { body: `Started a ${mode} call. Join: ${url}` });
    await this.db.query(`UPDATE chat_calls SET message_id = $2 WHERE id = $1`, [callId, msg.id]);
    await this.db.query(`INSERT INTO chat_call_joins (call_id, user_id, company_id) VALUES ($1,$2,$3)`, [callId, user.id, this.db.companyId]);
    await this.audit.record({ action: 'chat.call_started', entity: 'chat_channel', entityId: channelId, meta: { call_id: callId, mode, provider } });
    return { needs_link: false, call: await this.one(callId, user.id) };
  }

  /** One click: records that the person joined and gives them the link. */
  async join(user: AuthUser, callId: string) {
    const c = await this.db.one<any>(`SELECT * FROM chat_calls WHERE id = $1`, [callId]);
    if (!c) throw new NotFoundException('Call not found');
    await this.chat.getChannel(user, c.channel_id);
    await this.expire(c.channel_id);
    const cur = await this.db.one<any>(`SELECT status FROM chat_calls WHERE id = $1`, [callId]);
    if (cur.status !== 'active') throw new ConflictException('This call has ended');
    await this.db.query(`INSERT INTO chat_call_joins (call_id, user_id, company_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [callId, user.id, this.db.companyId]);
    return { url: c.meet_url, call: await this.one(callId, user.id) };
  }

  /** Ends the call and says so in the conversation. The person who started it, a channel admin or a chat administrator may end it. */
  async end(user: AuthUser, callId: string) {
    const c = await this.db.one<any>(`SELECT * FROM chat_calls WHERE id = $1`, [callId]);
    if (!c) throw new NotFoundException('Call not found');
    const ch = await this.chat.getChannel(user, c.channel_id);
    if (c.status !== 'active') throw new ConflictException('This call has already ended');
    if (c.started_by !== user.id && ch.my_role !== 'admin' && !this.policy.can(user, 'chat', 'manage')) throw new ForbiddenException('Only the person who started the call, or a channel admin, can end it');
    const upd = await this.db.one<any>(`UPDATE chat_calls SET status = 'ended', ended_by = $2, ended_at = now(), ended_reason = 'ended' WHERE id = $1 AND status = 'active' RETURNING started_at, ended_at`, [callId, user.id]);
    if (!upd) throw new ConflictException('This call has already ended');
    const joins = (await this.db.one<{ n: number }>(`SELECT count(*)::int AS n FROM chat_call_joins WHERE call_id = $1`, [callId]))!.n;
    const mins = Math.max(0, Math.round((new Date(upd.ended_at).getTime() - new Date(upd.started_at).getTime()) / 60000));
    const sys = await this.db.one<{ id: string }>(
      `INSERT INTO chat_messages (company_id, channel_id, author_id, kind, body) VALUES ($1,$2,$3,'system',$4) RETURNING id`,
      [this.db.companyId, c.channel_id, user.id, `${user.fullName} ended the call after ${mins} ${mins === 1 ? 'minute' : 'minutes'}. ${joins} ${joins === 1 ? 'person' : 'people'} joined.`]);
    await this.db.query(`UPDATE chat_calls SET end_message_id = $2 WHERE id = $1`, [callId, sys!.id]);
    if (c.calendar_event_id) await GoogleMeet.remove(c.calendar_event_id);
    await this.audit.record({ action: 'chat.call_ended', entity: 'chat_channel', entityId: c.channel_id, meta: { call_id: callId, minutes: mins, joined: joins } });
    return this.one(callId, user.id);
  }

  status() {
    const auto = GoogleMeet.configured();
    return { mode: auto ? 'google_calendar' : 'meet_link_pasted', auto_link: auto, missing: auto ? [] : GoogleMeet.missing(), create_url: MEET_NEW_URL };
  }
}
