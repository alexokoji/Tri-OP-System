import { JobsService } from '../src/platform/jobs/jobs.service';
import { ChatService } from '../src/modules/chat/chat.service';
import { boot, Ctx } from './helpers';

const COO = 'coo@triconna.demo', MD = 'md@triconna.demo', HR = 'hr@triconna.demo', HOD = 'hod.sales@triconna.demo', MGR = 'sales.manager@triconna.demo', ADMIN = 'admin@triconna.demo';
const S1 = 'sales1@triconna.demo', S2 = 'sales2@triconna.demo', FIN = 'finance1@triconna.demo', STAFF = 'staff@triconna.demo', AUD = 'auditor@triconna.demo', CX = 'cx@triconna.demo', PM = 'pm@triconna.demo';

describe('Team chat', () => {
  let c: Ctx;
  const raw = async <T = any>(sql: string, p: any[] = []) => (await c.db.system(sql, p)).rows as T[];
  const uid = async (email: string) => (await c.get(email, '/me')).body.id as string;
  const notes = async (who: string, type: string) => (await c.get(who, '/notifications')).body.data.filter((n: any) => n.type === type);
  const channels = async (who: string) => (await c.get(who, '/chat/channels')).body.data as any[];
  const chan = async (who: string, name: string) => (await channels(who)).find((x) => x.name === name);
  const say = (who: string, channel: string, body: string, extra: object = {}) => c.post(who, `/chat/channels/${channel}/messages`, { body, ...extra });
  const tenant = async <T>(fn: () => Promise<T>) => c.db.runInTenant(await c.companyId(), undefined, fn);
  let seq = 0, general: string, announcements: string, salesTeam: string;
  const mkChannel = async (who: string, extra: object = {}) => (await c.post(who, '/chat/channels', { kind: 'public', name: `Room ${++seq}`, ...extra })).body;

  beforeAll(async () => {
    c = await boot();
    general = (await chan(S1, 'general')).id;
    announcements = (await chan(S1, 'announcements')).id;
    salesTeam = (await chan(S1, 'Sales team')).id;
  });
  afterAll(async () => { await c.app.close(); });

  describe('Standing channels follow the org chart', () => {
    it('puts everyone in General and Announcements, and each person in their own department\'s channel', async () => {
      for (const who of [S1, FIN, STAFF, HR]) {
        const names = (await channels(who)).map((x) => x.name);
        expect(names).toEqual(expect.arrayContaining(['general', 'announcements']));
      }
      expect((await channels(S1)).map((x) => x.name)).toContain('Sales team');
      expect((await channels(FIN)).map((x) => x.name)).toContain('Finance team');
      expect((await channels(FIN)).map((x) => x.name)).not.toContain('Sales team');
      expect((await c.get(FIN, `/chat/channels/${salesTeam}`)).status).toBe(404);          // another department's private channel does not exist for them
    });

    it('makes the head of department its admin', async () => {
      const ch = (await c.get(HOD, `/chat/channels/${salesTeam}`)).body;
      expect(ch.my_role).toBe('admin');
      expect(ch.members.find((m: any) => m.name.startsWith('Hauwa')).role).toBe('admin');
      expect(ch.members.length).toBeGreaterThanOrEqual(4);
    });

    it('moves people when they change department, and removes leavers', async () => {
      const s2 = await uid(S2);
      const fin = (await raw(`SELECT id FROM departments WHERE name = 'Finance'`))[0].id, sales = (await raw(`SELECT id FROM departments WHERE name = 'Sales'`))[0].id;
      await raw(`UPDATE users SET department_id = $2 WHERE id = $1`, [s2, fin]);
      const out = await c.post(HR, '/chat/admin/sync');
      expect(out.body.removed).toBeGreaterThanOrEqual(1);
      expect((await channels(S2)).map((x) => x.name)).toEqual(expect.arrayContaining(['Finance team']));
      expect((await c.get(S2, `/chat/channels/${salesTeam}`)).status).toBe(404);
      await raw(`UPDATE users SET department_id = $2 WHERE id = $1`, [s2, sales]);
      await c.post(HR, '/chat/admin/sync');
      expect((await channels(S2)).map((x) => x.name)).toContain('Sales team');
      // a leaver loses every membership
      await raw(`UPDATE users SET status = 'disabled' WHERE id = $1`, [s2]);
      await c.post(HR, '/chat/admin/sync');
      expect((await raw(`SELECT count(*)::int AS n FROM chat_members WHERE user_id = $1`, [s2]))[0].n).toBe(0);
      await raw(`UPDATE users SET status = 'active' WHERE id = $1`, [s2]);
      await c.post(HR, '/chat/admin/sync');
      expect((await channels(S2)).map((x) => x.name)).toContain('Sales team');
    });

    it('cannot be left, renamed or archived by members', async () => {
      const s1 = await uid(S1);
      expect((await c.http.delete(`/chat/channels/${general}/members/${s1}`).set('authorization', `Bearer ${await c.as(S1)}`)).status).toBe(400);
      expect((await c.patch(HOD, `/chat/channels/${salesTeam}`, { name: 'Renamed' })).status).toBe(400);
      expect((await c.post(HOD, `/chat/channels/${salesTeam}/archive`)).status).toBe(400);
    });

    it('is closed to the auditor and to anyone outside the company', async () => {
      expect((await c.get(AUD, '/chat/channels')).status).toBe(403);
    });
  });

  describe('Channels you create', () => {
    it('makes you its admin, and keeps a private channel invisible to others', async () => {
      const s2 = await uid(S2);
      const room = await mkChannel(S1, { kind: 'private', name: 'Closing deals', member_ids: [s2] });
      expect(room).toMatchObject({ kind: 'private', name: 'closing-deals' });
      expect((await c.get(S1, `/chat/channels/${room.id}`)).body.my_role).toBe('admin');
      expect((await c.get(S2, `/chat/channels/${room.id}`)).status).toBe(200);
      expect((await c.get(FIN, `/chat/channels/${room.id}`)).status).toBe(404);
      expect((await c.get(FIN, `/chat/channels/${room.id}/messages`)).status).toBe(404);
      expect((await say(FIN, room.id, 'let me in')).status).toBe(404);
      expect((await c.post(FIN, `/chat/channels/${room.id}/join`)).status).toBe(404);
      expect((await notes(S2, 'chat.added')).some((n: any) => n.title.includes('#closing-deals'))).toBe(true);
    });

    it('checks names and members', async () => {
      await mkChannel(S1, { name: 'Unique Name' });
      expect((await c.post(S2, '/chat/channels', { kind: 'public', name: 'unique name' })).status).toBe(409);
      expect((await c.post(S2, '/chat/channels', { kind: 'public', name: '!!' })).status).toBe(400);
      expect((await c.post(S2, '/chat/channels', { kind: 'public', name: 'ghost room', member_ids: ['00000000-0000-0000-0000-000000000000'] })).status).toBe(400);
      expect((await c.post(S2, '/chat/channels', { kind: 'public', name: 'x' })).status).toBe(400);
    });

    it('lets anyone read a public channel and join it, and listing shows what is left to join', async () => {
      const room = await mkChannel(S1, { name: 'Open house' });
      expect((await c.get(FIN, '/chat/channels/discover')).body.data.map((x: any) => x.name)).toContain('open-house');
      await say(S1, room.id, 'Anyone can read this');
      expect((await c.get(FIN, `/chat/channels/${room.id}/messages`)).body.data).toHaveLength(1);
      expect((await c.get(FIN, `/chat/channels/${room.id}`)).body.member).toBe(false);
      expect((await c.post(FIN, `/chat/channels/${room.id}/join`)).body.joined).toBe(true);
      expect((await chan(FIN, 'open-house'))).toBeTruthy();
      expect((await c.get(FIN, '/chat/channels/discover')).body.data.map((x: any) => x.name)).not.toContain('open-house');
    });

    it('lets admins manage members and roles, and members leave', async () => {
      const [s2, fin] = [await uid(S2), await uid(FIN)];
      const room = await mkChannel(S1, { kind: 'private', name: 'Managed room' });
      expect((await c.post(S2, `/chat/channels/${room.id}/members`, { user_ids: [fin] })).status).toBe(404);          // not a member
      expect((await c.post(S1, `/chat/channels/${room.id}/members`, { user_ids: [s2, fin] })).body.added).toBe(2);
      expect((await c.post(S2, `/chat/channels/${room.id}/members`, { user_ids: [await uid(STAFF)] })).status).toBe(403);   // a member, but not an admin
      expect((await c.put(S1, `/chat/channels/${room.id}/members/${s2}/role`, { role: 'admin' })).body.role).toBe('admin');
      expect((await c.post(S2, `/chat/channels/${room.id}/members`, { user_ids: [await uid(STAFF)] })).body.added).toBe(1);
      expect((await c.http.delete(`/chat/channels/${room.id}/members/${fin}`).set('authorization', `Bearer ${await c.as(FIN)}`)).body.removed).toBe(true);   // leaving
      expect((await c.get(FIN, `/chat/channels/${room.id}`)).status).toBe(404);
      expect((await c.http.delete(`/chat/channels/${room.id}/members/${await uid(STAFF)}`).set('authorization', `Bearer ${await c.as(S2)}`)).body.removed).toBe(true);
    });

    it('archives and restores, blocking posts while archived', async () => {
      const room = await mkChannel(S1, { name: 'Short lived' });
      expect((await c.post(S2, `/chat/channels/${room.id}/archive`)).status).toBe(403);
      await c.post(S1, `/chat/channels/${room.id}/archive`);
      expect((await say(S1, room.id, 'still here?')).status).toBe(409);
      expect((await channels(S1)).map((x) => x.name)).not.toContain('short-lived');
      expect((await c.post(S1, `/chat/channels/${room.id}/restore`)).status).toBe(201);
      expect((await say(S1, room.id, 'back')).status).toBe(201);
    });
  });

  describe('Direct and group conversations', () => {
    it('gives two people one conversation, whoever starts it, with the other person\'s name', async () => {
      const [s1, fin] = [await uid(S1), await uid(FIN)];
      const a = (await c.post(S1, '/chat/conversations', { user_ids: [fin] })).body, b = (await c.post(FIN, '/chat/conversations', { user_ids: [s1] })).body;
      expect(a.id).toBe(b.id);
      expect(a.kind).toBe('dm');
      expect((await channels(S1)).find((x) => x.id === a.id).name).toContain('Funke');
      expect((await channels(FIN)).find((x) => x.id === a.id).name).toContain('Sade');
    });

    it('is private to its people, notifies the other side, and respects muting', async () => {
      const [s1, hr, staff] = [await uid(S1), await uid(HR), await uid(STAFF)];
      const dm = (await c.post(S1, '/chat/conversations', { user_ids: [hr] })).body;
      expect((await c.get(STAFF, `/chat/channels/${dm.id}/messages`)).status).toBe(404);
      expect((await c.get(COO, `/chat/channels/${dm.id}`)).status).toBe(404);
      expect((await c.get(ADMIN, `/chat/admin/channels/${dm.id}/export`)).status).toBe(403);
      await say(S1, dm.id, 'Quick question about my leave balance');
      expect((await notes(HR, 'chat.message')).some((n: any) => n.title === 'Sade Sales Executive' && n.body.includes('leave balance'))).toBe(true);
      await c.put(HR, `/chat/channels/${dm.id}/mute`, { muted: true });
      const before = (await notes(HR, 'chat.message')).length;
      await say(S1, dm.id, 'Are you there?');
      expect((await notes(HR, 'chat.message')).length).toBe(before);
      void s1; void staff;
    });

    it('allows groups of up to nine and nothing else', async () => {
      const people = [await uid(FIN), await uid(HR)];
      const g = (await c.post(S1, '/chat/conversations', { user_ids: people })).body;
      expect(g.kind).toBe('group');
      expect((await c.get(HR, `/chat/channels/${g.id}`)).status).toBe(200);
      const many = await Promise.all([MGR, S2, STAFF, PM, CX, COO, MD, HOD, AUD].map(uid));
      expect((await c.post(S1, '/chat/conversations', { user_ids: many })).status).toBe(400);
      expect((await c.post(S1, '/chat/conversations', { user_ids: [await uid(S1)] })).status).toBe(400);
      expect((await c.post(S1, '/chat/conversations', { user_ids: ['00000000-0000-0000-0000-000000000000'] })).status).toBe(400);
    });
  });

  describe('Messages', () => {
    let room: string;
    beforeAll(async () => { room = (await mkChannel(S1, { name: 'Message tests', member_ids: [await uid(S2), await uid(MGR)] })).id; });

    it('rejects empty and over-long messages and tidies whitespace', async () => {
      expect((await say(S1, room, '   ')).status).toBe(400);
      expect((await say(S1, room, 'x'.repeat(4001))).status).toBe(400);
      const m = await say(S1, room, '  Hello team  ');
      expect(m.status).toBe(201);
      expect(m.body).toMatchObject({ body: 'Hello team', author: { name: 'Sade Sales Executive' }, reply_count: 0, deleted: false });
    });

    it('pages backwards and catches up forwards by sequence number', async () => {
      const room2 = (await mkChannel(S1, { name: 'Paging room' })).id;
      const ids: number[] = [];
      for (let i = 1; i <= 5; i++) ids.push((await say(S1, room2, `Message ${i}`)).body.seq);
      const latest = (await c.get(S1, `/chat/channels/${room2}/messages?limit=2`)).body;
      expect(latest.data.map((m: any) => m.body)).toEqual(['Message 4', 'Message 5']);
      expect(latest.has_more).toBe(true);
      const older = (await c.get(S1, `/chat/channels/${room2}/messages?limit=2&before_seq=${latest.data[0].seq}`)).body;
      expect(older.data.map((m: any) => m.body)).toEqual(['Message 2', 'Message 3']);
      const rest = (await c.get(S1, `/chat/channels/${room2}/messages?limit=10&before_seq=${older.data[0].seq}`)).body;
      expect(rest).toMatchObject({ has_more: false, data: [expect.objectContaining({ body: 'Message 1' })] });
      const caught = (await c.get(S1, `/chat/channels/${room2}/messages?after_seq=${ids[2]}`)).body;
      expect(caught.data.map((m: any) => m.body)).toEqual(['Message 4', 'Message 5']);
      expect((await c.get(S1, `/chat/channels/${room2}/messages?before_seq=abc`)).status).toBe(400);
    });

    it('keeps replies in a one-level thread with counts', async () => {
      const root = (await say(S1, room, 'Who has the site keys?')).body;
      const r1 = await say(S2, room, 'I do', { parent_id: root.id });
      expect(r1.body.parent_id).toBe(root.id);
      await say(MGR, room, 'Me too', { parent_id: root.id });
      expect((await say(S1, room, 'nested', { parent_id: r1.body.id })).status).toBe(400);
      expect((await say(S1, room, 'lost', { parent_id: '00000000-0000-0000-0000-000000000000' })).status).toBe(404);
      const list = (await c.get(S1, `/chat/channels/${room}/messages?limit=100`)).body.data;
      expect(list.find((m: any) => m.id === root.id)).toMatchObject({ reply_count: 2 });
      expect(list.some((m: any) => m.id === r1.body.id)).toBe(false);              // replies stay out of the channel view
      const thread = (await c.get(S1, `/chat/channels/${room}/messages?thread=${root.id}`)).body.data;
      expect(thread.map((m: any) => m.body)).toEqual(['Who has the site keys?', 'I do', 'Me too']);
      expect((await notes(S1, 'chat.reply')).length).toBeGreaterThanOrEqual(2);
    });

    it('counts unread messages and mentions per channel until marked read', async () => {
      const r = (await mkChannel(S1, { name: 'Unread room', member_ids: [await uid(S2)] })).id;
      await say(S1, r, 'one'); await say(S1, r, 'two @sales2 take a look'); const last = (await say(S1, r, 'three')).body;
      const mine = (await channels(S2)).find((x) => x.id === r);
      expect(mine).toMatchObject({ unread: 3, unread_mentions: 1, last_seq: last.seq });
      expect((await channels(S1)).find((x) => x.id === r).unread).toBe(0);              // your own messages are never unread
      const read = await c.post(S2, `/chat/channels/${r}/read`, {});
      expect(read.body.last_read_seq).toBe(last.seq);
      expect((await channels(S2)).find((x) => x.id === r)).toMatchObject({ unread: 0, unread_mentions: 0 });
      await say(S1, r, 'four');
      expect((await channels(S2)).find((x) => x.id === r).unread).toBe(1);
    });

    it('notifies people mentioned by @handle or by id, only if they are in the channel', async () => {
      const [s2, fin] = [await uid(S2), await uid(FIN)];
      const m = (await say(S1, room, 'Please review @sales2 and @finance1 and @nobody.here', { mentions: [fin] })).body;
      expect(m.mentions.map((x: any) => x.name)).toEqual(['Segun Sales Executive']);          // finance is not in this channel, so is not told
      expect((await notes(S2, 'chat.mention')).some((n: any) => n.link.message_id === m.id)).toBe(true);
      expect((await notes(FIN, 'chat.mention')).some((n: any) => n.link?.message_id === m.id)).toBe(false);
      expect(JSON.stringify(m)).not.toContain(fin);
      void s2;
    });

    it('lets only a channel admin or management notify everyone', async () => {
      expect((await say(S2, room, 'ATTENTION', { mention_all: true })).status).toBe(403);
      expect((await say(S1, room, 'Team meeting at 3', { mention_all: true })).status).toBe(201);
      expect((await notes(S2, 'chat.mention_all')).length).toBeGreaterThanOrEqual(1);
      expect((await say(COO, general, 'Office closed Friday', { mention_all: true })).status).toBe(201);
      const dm = (await c.post(S1, '/chat/conversations', { user_ids: [await uid(S2)] })).body;
      expect((await say(S1, dm.id, 'hey', { mention_all: true })).status).toBe(403);
    });

    it('keeps attachments by link, at most five', async () => {
      const files = Array.from({ length: 7 }, (_, i) => ({ name: `file${i}.pdf`, url: `https://example.invalid/f${i}`, size_bytes: 100, content_type: 'application/pdf' }));
      expect((await say(S1, room, 'Too many', { attachments: files })).status).toBe(400);
      const m = await say(S1, room, 'Documents attached', { attachments: files.slice(0, 5) });
      expect(m.body.attachments).toHaveLength(5);
      expect((await say(S1, room, 'bad link', { attachments: [{ name: 'x', url: 'nope' }] })).status).toBe(400);
    });
  });

  describe('Announcements', () => {
    it('can be posted by management only, but anyone can reply in a thread', async () => {
      expect((await say(S1, announcements, 'My own announcement')).status).toBe(403);
      expect((await say(FIN, announcements, 'Mine too')).status).toBe(403);
      const post = await say(COO, announcements, 'Quarter results are in');
      expect(post.status).toBe(201);
      for (const who of [MD, HR]) expect((await say(who, announcements, `Update from ${who}`)).status).toBe(201);
      const reply = await say(S1, announcements, 'Congratulations everyone', { parent_id: post.body.id });
      expect(reply.status).toBe(201);
      expect((await c.get(S1, `/chat/channels/${announcements}`)).body.can_post).toBe(false);
      expect((await c.get(COO, `/chat/channels/${announcements}`)).body.can_post).toBe(true);
    });
  });

  describe('Editing, deleting, reacting, pinning', () => {
    let room: string;
    beforeAll(async () => { room = (await mkChannel(S1, { name: 'Edit room', member_ids: [await uid(S2), await uid(MGR)] })).id; });

    it('lets authors edit their own words, keeping the earlier wording on record', async () => {
      const m = (await say(S1, room, 'Meeting at 2pm')).body;
      expect((await c.patch(S2, `/chat/messages/${m.id}`, { body: 'Meeting at 3pm' })).status).toBe(403);
      const e = await c.patch(S1, `/chat/messages/${m.id}`, { body: 'Meeting at 3pm' });
      expect(e.body).toMatchObject({ body: 'Meeting at 3pm' });
      expect(e.body.edited_at).toBeTruthy();
      expect((await raw(`SELECT body FROM chat_message_edits WHERE message_id = $1`, [m.id])).map((r) => r.body)).toEqual(['Meeting at 2pm']);
      expect((await c.patch(S1, `/chat/messages/${m.id}`, { body: '   ' })).status).toBe(400);
    });

    it('tells newly mentioned people when an edit adds them', async () => {
      const m = (await say(S1, room, 'Update soon')).body;
      await c.patch(S1, `/chat/messages/${m.id}`, { body: 'Update soon, @sales2 please check' });
      expect((await notes(S2, 'chat.mention')).some((n: any) => n.link.message_id === m.id)).toBe(true);
    });

    it('removes messages for the author, a channel admin or chat administrators, and leaves a gap', async () => {
      const mine = (await say(S2, room, 'oops wrong channel')).body;
      expect((await c.http.delete(`/chat/messages/${mine.id}`).set('authorization', `Bearer ${await c.as(MGR)}`)).status).toBe(403);
      expect((await c.http.delete(`/chat/messages/${mine.id}`).set('authorization', `Bearer ${await c.as(S2)}`)).body.deleted).toBe(true);
      const shown = (await c.get(S1, `/chat/channels/${room}/messages?limit=100`)).body.data.find((m: any) => m.id === mine.id);
      expect(shown).toMatchObject({ deleted: true, body: null, mentions: [], reactions: [] });
      const rude = (await say(S2, room, 'something inappropriate')).body;
      expect((await c.http.delete(`/chat/messages/${rude.id}`).set('authorization', `Bearer ${await c.as(S1)}`)).body.deleted).toBe(true);          // S1 administers the room
      expect((await raw(`SELECT action FROM audit_log WHERE action = 'chat.message_removed' AND entity_id = $1`, [rude.id]))).toHaveLength(1);
      expect((await raw(`SELECT action FROM audit_log WHERE entity_id = $1 AND action = 'chat.message_removed'`, [mine.id]))).toHaveLength(0);          // own deletions are not audited
      expect((await c.patch(S2, `/chat/messages/${mine.id}`, { body: 'undelete' })).status).toBe(409);
      expect((await say(S1, room, 'reply to nothing', { parent_id: mine.id })).status).toBe(409);
    });

    it('toggles reactions, counting each person once per emoji', async () => {
      const m = (await say(S1, room, 'Lunch?')).body;
      const post = (who: string, emoji: string) => c.post(who, `/chat/messages/${m.id}/reactions`, { emoji });
      await post(S1, '👍'); await post(S2, '👍'); await post(S2, '👍'); await post(S2, '🎉');
      const seen = (await c.get(S2, `/chat/channels/${room}/messages?limit=100`)).body.data.find((x: any) => x.id === m.id).reactions;
      expect(seen).toEqual([{ emoji: '👍', count: 2, mine: true }, { emoji: '🎉', count: 1, mine: true }]);
      expect((await c.get(MGR, `/chat/channels/${room}/messages?limit=100`)).body.data.find((x: any) => x.id === m.id).reactions[0].mine).toBe(false);
      await c.http.delete(`/chat/messages/${m.id}/reactions`).set('authorization', `Bearer ${await c.as(S2)}`).send({ emoji: '👍' });
      expect((await c.get(S2, `/chat/channels/${room}/messages?limit=100`)).body.data.find((x: any) => x.id === m.id).reactions.map((r: any) => r.emoji)).toEqual(['👍', '🎉']);
      expect((await post(S2, 'not an emoji at all')).status).toBe(400);
    });

    it('pins first messages for admins only, up to twenty', async () => {
      const m = (await say(S1, room, 'House rules: be kind')).body;
      expect((await c.post(S2, `/chat/messages/${m.id}/pin`)).status).toBe(403);
      expect((await c.post(S1, `/chat/messages/${m.id}/pin`)).body.pinned).toBe(true);
      expect((await c.get(S2, `/chat/channels/${room}/pins`)).body.data.map((p: any) => p.body)).toEqual(['House rules: be kind']);
      const reply = (await say(S2, room, 'agreed', { parent_id: m.id })).body;
      expect((await c.post(S1, `/chat/messages/${reply.id}/pin`)).status).toBe(400);
      await c.http.delete(`/chat/messages/${m.id}/pin`).set('authorization', `Bearer ${await c.as(S1)}`);
      expect((await c.get(S2, `/chat/channels/${room}/pins`)).body.data).toHaveLength(0);
      for (let i = 0; i < 20; i++) await c.post(S1, `/chat/messages/${(await say(S1, room, `pin ${i}`)).body.id}/pin`);
      expect((await c.post(S1, `/chat/messages/${(await say(S1, room, 'one too many')).body.id}/pin`)).status).toBe(409);
    });
  });

  describe('Shared records and message → task', () => {
    it('attaches a record to a message, but only one the sender may open', async () => {
      const room = (await mkChannel(S1, { kind: 'private', name: 'Records room', member_ids: [await uid(MGR)] })).id;
      const task = (await raw(`SELECT id, title FROM tasks WHERE title ILIKE 'Site survey%' LIMIT 1`))[0];
      expect((await say(PM, room, 'See this task', { link: { entity_type: 'task', entity_id: task.id } })).status).toBe(404);          // PM is not in the room
      const ok = await say(MGR, room, 'Survey status?', { link: { entity_type: 'task', entity_id: task.id } });
      expect(ok.status).toBe(201);
      expect(ok.body.links[0]).toMatchObject({ entity_type: 'task', entity_id: task.id, label: expect.stringContaining('Site survey') });
      expect((await say(S1, room, 'And this one', { link: { entity_type: 'task', entity_id: task.id } })).status).toBe(404);          // sales1 cannot see that project's task
      expect((await say(MGR, room, 'Ghost', { link: { entity_type: 'ticket', entity_id: '00000000-0000-0000-0000-000000000000' } })).status).toBe(404);
    });

    it('turns a message into a task linked back to the conversation, with a note in the thread', async () => {
      const room = (await mkChannel(S1, { kind: 'private', name: 'Task room', member_ids: [await uid(S2)] })).id;
      const msg = (await say(S1, room, 'Please send the Sky View brochure to the new leads by Friday')).body;
      const t = await c.post(S2, `/chat/messages/${msg.id}/task`, { due_at: new Date(Date.now() + 3 * 864e5).toISOString() });
      expect(t.status).toBe(201);
      expect(t.body).toMatchObject({ title: 'Please send the Sky View brochure to the new leads by Friday', linked_type: 'chat_message', linked_id: msg.id });
      expect(t.body.description).toContain('Sade Sales Executive');
      const thread = (await c.get(S1, `/chat/channels/${room}/messages?thread=${msg.id}`)).body.data;
      expect(thread.at(-1)).toMatchObject({ kind: 'system', body: expect.stringContaining('created a task from this message') });
      expect(thread.at(-1).links[0]).toMatchObject({ entity_type: 'task', entity_id: t.body.id });
      expect((await c.post(STAFF, `/chat/messages/${msg.id}/task`, {})).status).toBe(404);          // cannot see the message
      expect((await c.post(S2, `/chat/messages/${msg.id}/task`, { assignee_id: await uid(S1) })).status).toBe(403);          // no right to assign to others
      expect((await c.post(MGR, `/chat/messages/${msg.id}/task`, { title: 'Brochure', assignee_id: await uid(S1) })).status).toBe(404);          // manager is not in the room
    });
  });

  describe('Search honours membership', () => {
    it('finds messages in channels you belong to and in public channels, never in others\' private ones', async () => {
      const secret = (await mkChannel(S1, { kind: 'private', name: 'Hush room' })).id;
      await say(S1, secret, 'the zebra password is hidden here');
      const open = (await mkChannel(S1, { name: 'Loud room' })).id;
      await say(S1, open, 'the zebra parade is public knowledge');
      const dm = (await c.post(S1, '/chat/conversations', { user_ids: [await uid(HR)] })).body;
      await say(S1, dm.id, 'zebra in a private chat');
      const mine = (await c.get(S1, '/chat/search?q=zebra')).body.data;
      expect(mine.map((r: any) => r.channel)).toEqual(expect.arrayContaining(['hush-room', 'loud-room']));
      expect(mine).toHaveLength(3);
      const other = (await c.get(FIN, '/chat/search?q=zebra')).body.data;
      expect(other.map((r: any) => r.channel)).toEqual(['loud-room']);
      expect((await c.get(HR, '/chat/search?q=zebra')).body.data.map((r: any) => r.channel).sort()).toEqual(['Sade Sales Executive', 'loud-room']);
    });

    it('narrows by channel, author and date, ignores deleted messages and rejects tiny queries', async () => {
      const r = (await mkChannel(S1, { name: 'Search filters', member_ids: [await uid(S2)] })).id;
      const a = (await say(S1, r, 'quokka sighting at the estate')).body; await say(S2, r, 'quokka sighting confirmed');
      expect((await c.get(S1, `/chat/search?q=quokka&author_id=${await uid(S2)}`)).body.data).toHaveLength(1);
      expect((await c.get(S1, `/chat/search?q=quokka&channel_id=${r}`)).body.data).toHaveLength(2);
      expect((await c.get(S1, `/chat/search?q=quokka&from=${encodeURIComponent(new Date(Date.now() + 864e5).toISOString())}`)).body.data).toHaveLength(0);
      await c.http.delete(`/chat/messages/${a.id}`).set('authorization', `Bearer ${await c.as(S1)}`);
      expect((await c.get(S1, '/chat/search?q=quokka')).body.data).toHaveLength(1);
      expect((await c.get(S1, '/chat/search?q=a')).status).toBe(400);
      expect((await c.get(S1, '/chat/search?q=100%25')).body.data).toEqual([]);          // wildcards are literal
    });
  });

  describe('Presence', () => {
    it('follows clock-in for staff on the attendance register', async () => {
      const cx = await uid(CX);
      await c.post(CX, '/chat/presence');
      const pres = async () => (await c.get(S1, `/chat/presence?user_ids=${cx}`)).body.data[0];
      expect(await pres()).toMatchObject({ status: 'offline', clocked_in: false });          // active in chat, but not clocked in
      const clock = await c.post(CX, '/hr/attendance/clock-in', { mode: 'remote' });
      expect(clock.status).toBe(201);
      await c.post(CX, '/chat/presence');
      expect(await pres()).toMatchObject({ status: 'online', clocked_in: true });
      await raw(`UPDATE chat_presence SET last_seen_at = now() - interval '10 minutes' WHERE user_id = $1`, [cx]);
      expect((await pres()).status).toBe('away');
    });

    it('is simply activity for people outside the register', async () => {
      const outside = ADMIN, admin = await uid(outside);
      await raw(`UPDATE employees SET status = 'exited' WHERE user_id = $1`, [admin]);          // IT is not on the attendance register
      expect((await c.get(S1, `/chat/presence?user_ids=${admin}`)).body.data[0]).toMatchObject({ status: 'offline', clocked_in: null });
      await c.post(outside, '/chat/presence');
      expect((await c.get(S1, `/chat/presence?user_ids=${admin}`)).body.data[0].status).toBe('online');
      expect((await c.get(S1, '/chat/presence')).body.data).toEqual([]);
    });
  });

  describe('Administration: export, retention, access', () => {
    it('is for HR and IT, not for ordinary staff or executives', async () => {
      for (const who of [S1, COO, MD, HOD]) expect((await c.get(who, '/chat/admin/channels')).status).toBe(403);
      const list = (await c.get(HR, '/chat/admin/channels')).body.data;
      expect(list.map((x: any) => x.name)).toEqual(expect.arrayContaining(['general', 'announcements', 'Sales team']));
      expect(list.every((x: any) => x.kind === 'public' || x.kind === 'private')).toBe(true);
      expect((await c.get(ADMIN, '/chat/admin/channels')).status).toBe(200);
    });

    it('exports a channel as JSON or CSV, safely, and records every export', async () => {
      const room = (await mkChannel(S1, { name: 'Export room' })).id;
      await say(S1, room, 'Normal message'); await say(S1, room, '=HYPERLINK("http://evil.invalid","click")');
      const json = (await c.get(HR, `/chat/admin/channels/${room}/export`)).body;
      expect(json).toMatchObject({ count: 2, format: 'json', channel: { name: 'export-room' } });
      const csv = (await c.get(HR, `/chat/admin/channels/${room}/export?format=csv`)).body;
      expect(csv.filename).toBe('chat-export-room.csv');
      expect(csv.content.split('\n')[0]).toBe('"seq","time","author","in_reply_to","message","edited","deleted"');
      expect(csv.content).toContain(`"'=HYPERLINK(`);
      expect((await raw(`SELECT count(*)::int AS n FROM audit_log WHERE action = 'chat.exported' AND entity_id = $1`, [room]))[0].n).toBe(2);
      const group = (await c.post(S1, '/chat/conversations', { user_ids: [await uid(FIN), await uid(HR)] })).body;
      expect((await c.get(HR, `/chat/admin/channels/${group.id}/export`)).status).toBe(403);
    });

    it('applies retention by channel or company, keeping pinned messages and live threads', async () => {
      const room = (await mkChannel(S1, { name: 'Retention room' })).id;
      expect((await c.patch(S1, `/chat/channels/${room}`, { retention_days: 30 })).status).toBe(403);          // admins of a room cannot set retention
      expect((await c.patch(HR, `/chat/channels/${room}`, { retention_days: 30 })).body.retention_days).toBe(30);
      const old = (await say(S1, room, 'ancient message')).body, pinned = (await say(S1, room, 'ancient but pinned')).body;
      const threadRoot = (await say(S1, room, 'old thread with a fresh reply')).body;
      await say(S1, room, 'fresh reply', { parent_id: threadRoot.id });
      await c.post(S1, `/chat/messages/${pinned.id}/pin`);
      await raw(`UPDATE chat_messages SET created_at = now() - interval '45 days' WHERE id = ANY($1::uuid[])`, [[old.id, pinned.id, threadRoot.id]]);
      const out = await tenant(() => c.app.get(ChatService).runJobs());
      expect(out.purged).toBe(1);
      const left = (await c.get(S1, `/chat/channels/${room}/messages?limit=100`)).body.data.map((m: any) => m.body);
      expect(left).toEqual(['ancient but pinned', 'old thread with a fresh reply']);
      expect((await raw(`SELECT count(*)::int AS n FROM audit_log WHERE action = 'chat.retention_purge' AND entity_id = $1`, [room]))[0].n).toBe(1);
      // company-wide default
      expect((await c.put(HR, '/chat/admin/retention', { default_days: 365 })).body.default_days).toBe(365);
      expect((await c.put(HR, '/chat/admin/retention', { default_days: null })).body.default_days).toBeNull();
      expect((await c.put(S1, '/chat/admin/retention', { default_days: 1 })).status).toBe(403);
    });

    it('revokes a person\'s access to every conversation at once', async () => {
      const s2 = await uid(S2);
      const room = (await mkChannel(S1, { kind: 'private', name: 'Revoke room', member_ids: [s2] })).id;
      expect((await c.get(S2, `/chat/channels/${room}`)).status).toBe(200);
      const out = await c.post(HR, `/chat/admin/users/${s2}/revoke`);
      expect(out.body.removed).toBeGreaterThanOrEqual(3);
      expect((await c.get(S2, `/chat/channels/${room}`)).status).toBe(404);
      expect((await c.post(S1, `/chat/admin/users/${s2}/revoke`)).status).toBe(403);
      expect((await raw(`SELECT 1 FROM audit_log WHERE action = 'chat.access_revoked' AND entity_id = $1`, [s2]))).toHaveLength(1);
      // opening chat again restores the standing channels the org chart gives them
      expect((await channels(S2)).map((x) => x.name)).toEqual(expect.arrayContaining(['general', 'Sales team']));
    });

    it('runs from the scheduler', async () => {
      expect(JSON.stringify(await c.app.get(JobsService).tick())).toContain('"chat"');
    });
  });
});
