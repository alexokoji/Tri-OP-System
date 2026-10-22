'use strict';
/* chat: loaders for this module's data (COLL), what each route needs (NEEDS) and API-backed actions.
   Messages are fetched per channel (the open one, plus the open thread). There is no push: while the chat page is open
   it polls for messages after the last sequence number and refreshes the channel list's unread counts. */

const CHAT = { pres: {}, blobs: {}, timer: null, tick: 0, busy: false, dnd: null };
const chatType = c => c.system_key === 'announcements' ? 'announce' : c.kind === 'group' ? 'dm' : c.kind;
function mapChannel(c, member) {
  return {
    id: c.id, name: c.name || '', type: chatType(c), kind: c.kind, desc: c.topic || '', member, members: c.participants ? [SESS.uid, ...c.participants.map(p => p.id)] : [],
    memberCount: Number(c.members || 0), role: c.role || '', muted: !!c.muted, unread: Number(c.unread || 0), mentions: Number(c.unread_mentions || 0), lastSeq: Number(c.last_seq || 0),
    auto: !!(c.system_key || c.department_id), system: c.system_key || '', policy: c.post_policy || 'everyone', created: ms(c.created_at),
  };
}
COLL.channels = async () => {
  const [mine, more, dnd] = await Promise.all([API.list('/chat/channels'), API.list('/chat/channels/discover'), API.maybe('/chat/dnd')]);
  CHAT.dnd = dnd;
  const rows = mine.map(c => mapChannel(c, true)).concat(more.map(c => mapChannel({ ...c, kind: 'public' }, false)));
  loadPresence(rows); return rows;
};
const RX_TYPES = { task: 'task', project: 'project', ticket: 'ticket', lead: 'lead', client: 'client', sale: 'sale' };
function mapMessage(m) {
  const l = (m.links || [])[0];
  return {
    id: m.id, seq: m.seq, ch: m.channel_id, thread: m.parent_id || null, by: m.imported_author ? '' : m.author.id, byName: m.author.name, imported: m.imported || '', kind: m.kind, ts: ms(m.created_at), edited: !!m.edited_at,
    text: m.deleted ? 'This message was deleted.' : m.body, deleted: m.deleted, del: m.deleted && !m.reply_count, pinned: m.pinned, replies: m.reply_count || 0,
    rx: m.reactions || [], files: (m.attachments || []).map(a => ({ id: a.id, name: a.name, url: a.download_url, type: a.content_type || '' })),
    rec: l && RX_TYPES[l.entity_type] ? { type: l.entity_type, id: l.entity_id, label: l.label } : null,
    call: (CHAT.callByMsg || {})[m.id] || null,
  };
}
/* The channel the chat page shows: from the link, the last one opened, #general, or the first. */
function chatCurrent() {
  const chs = DB.q('channels').filter(canSeeCh); const q = ROUTE.q || {}; const p = ROUTE.parts[0] === 'chat' ? ROUTE.parts[1] : '';
  if (q.c) UI.chCur = q.c; else if (p) UI.chCur = p;
  return chs.find(c => c.id === UI.chCur) || chs.find(c => c.name === 'general') || chs[0];
}
async function fetchChannelMsgs(ch) {
  await chatLoadCalls(ch);
  const r = await API.get('/chat/channels/' + ch + '/messages', { limit: 100 });
  const t = UI.thread ? await API.maybe('/chat/channels/' + ch + '/messages', { thread: UI.thread, limit: 200 }) : null;
  const rows = r.data.concat(t ? t.data.filter(x => x.id !== UI.thread) : []).map(mapMessage);
  if (UI.thread && !rows.some(m => m.id === UI.thread) && t) { const root = t.data.find(x => x.id === UI.thread); if (root) rows.push(mapMessage(root)); }
  return rows;
}
COLL.messages = async () => {
  await DB.ensure(['channels']); const cur = chatCurrent(); if (!cur) return [];
  const fresh = await fetchChannelMsgs(cur.id); CHAT.loadedCh = cur.id; CHAT.loadedThr = UI.thread || null;
  return (DB.d.messages || []).filter(m => m.ch !== cur.id).concat(fresh);
};
/* Opening another channel or thread reloads the messages for it. */
NEEDS.chat = () => { if (DB.has('channels') && DB.has('messages')) { const c = chatCurrent(); if (c && (c.id !== CHAT.loadedCh || (UI.thread && UI.thread !== CHAT.loadedThr))) DB.invalidate(['messages']); } return ['channels', 'messages']; };

/* Presence of the people in direct conversations (online follows clock-in and recent activity). */
function loadPresence(chs) {
  const ids = uniq(chs.filter(c => c.type === 'dm').flatMap(c => c.members).filter(i => i !== SESS.uid)).slice(0, 200);
  if (ids.length) API.list('/chat/presence', { user_ids: ids.join(',') }).then(rows => { rows.forEach(r => { CHAT.pres[r.user_id] = r.status; }); }).catch(() => { });
}

/* Marks the open channel read and updates the shell badge. */
async function chatMarkRead(c, force) {
  if (!c || !c.member || !(c.unread || force)) return;
  c.unread = 0; c.mentions = 0;
  try { await API.post('/chat/channels/' + c.id + '/read', {}); } catch (e) { return; }
  refreshCounters(true);
}

/* ---------- polling while the chat page is open ---------- */
function chatPoll() { clearTimeout(CHAT.timer); CHAT.timer = setTimeout(chatTick, 4000); }
function chatOpen() { return ROUTE.parts[0] === 'chat' && SESS.uid && $('#msgs'); }
async function chatTick() {
  CHAT.timer = null; if (!chatOpen()) return;       // left the page: polling stops until it is drawn again
  const n = ++CHAT.tick; const ch = UI.chCur;
  try {
    if (n % 15 === 1) API.post('/chat/presence', {}).catch(() => { });
    const mine = DB.q('messages').filter(m => m.ch === ch); const last = mine.reduce((s, m) => Math.max(s, m.seq || 0), 0);
    const nu = (await API.get('/chat/channels/' + ch + '/messages', { after_seq: last, limit: 200 })).data;
    let changed = false;
    if (ch !== UI.chCur || !chatOpen()) return;
    if (nu.length || n % 4 === 0) {        // something new, or now and then to pick up edits, reactions and deletions
      const before = JSON.stringify(mine); const fresh = await fetchChannelMsgs(ch);
      if (ch !== UI.chCur || !chatOpen()) return;
      DB.d.messages = DB.all('messages').filter(m => m.ch !== ch).concat(fresh);
      changed = before !== JSON.stringify(DB.q('messages').filter(m => m.ch === ch));
    }
    if (changed) chatRefresh();
    if (nu.some(m => m.author.id !== SESS.uid)) { const c = DB.get('channels', ch); if (c && c.member) await chatMarkRead(c, true); }
    if (n % 3 === 0) { await DB.reload('channels'); if (chatOpen()) { chatListRefresh(); if (!DB.get('channels', UI.chCur)) render(); } }
  } catch (e) { console.warn('Chat sync failed', e); }
  finally { if (chatOpen()) chatPoll(); }
}

/* Files in messages are behind sign-in: images are fetched and shown from a local copy, other files download on click. */
async function chatBlob(url) {
  if (CHAT.blobs[url]) return CHAT.blobs[url];
  const r = await apiRequest('GET', url, { raw: true, query: { inline: 1 } });
  return (CHAT.blobs[url] = URL.createObjectURL(await r.blob()));
}
function chatImgs(root) { (root || document).querySelectorAll('img[data-src]').forEach(img => { const u = img.dataset.src; img.removeAttribute('data-src'); chatBlob(u).then(b => { img.src = b; }).catch(() => { img.alt = 'Could not load ' + img.alt; }); }); }
ACT['chat.file'] = async el => { try { const u = el.dataset.url; if (!u.startsWith('/files/')) return window.open(u, '_blank', 'noopener'); const r = await apiRequest('GET', u, { raw: true }); const a = document.createElement('a'); a.href = URL.createObjectURL(await r.blob()); a.download = el.dataset.name || 'file'; document.body.appendChild(a); a.click(); a.remove(); } catch (e) { toast(e.message || 'Could not download the file', 'bad'); } };
