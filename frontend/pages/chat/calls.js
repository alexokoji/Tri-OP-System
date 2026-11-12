'use strict';
/* Calls in chat (CHAT-09): a Zoho Meeting link shared into the conversation as a call card that everyone can join with one click.
   The link is posted in the chat for you. With Zoho set up on the server it is made for you; otherwise the person's own meeting room link (saved once)
   is used. The first time, Zoho Meeting opens, you copy your room link and paste it, and it is remembered for every call after that. */

CHAT.calls = []; CHAT.callByMsg = {}; CHAT.callCfg = null;
async function chatLoadCalls(ch) {
  try {
    if (!CHAT.callCfg) CHAT.callCfg = await API.maybe('/chat/calls/config');
    const rows = await API.list('/chat/channels/' + ch + '/calls');
    CHAT.calls = rows; CHAT.callByMsg = Object.fromEntries(rows.filter(c => c.message_id).map(c => [c.message_id, c]));
  } catch (e) { CHAT.calls = []; CHAT.callByMsg = {}; }
}
const callText = c => (c.started_by === SESS.uid ? 'You' : (c.started_by_name || 'Someone')) + ' started a ' + (c.mode === 'voice' ? 'voice' : 'video') + ' call';
function callCard(c) {
  const live = c.status === 'active'; const names = (c.joined || []).map(j => j.id === SESS.uid ? 'you' : j.name.split(' ')[0]);
  const state = live ? `In progress · ${c.join_count} joined${names.length ? ' (' + esc(names.slice(0, 5).join(', ')) + (names.length > 5 ? '…' : '') + ')' : ''}` : `Ended${c.ended_reason === 'timed_out' ? ' (closed automatically)' : ''} · ${c.duration_min} min · ${c.join_count} joined`;
  const ch = DB.get('channels', c.channel_id); const canEnd = c.started_by === SESS.uid || (ch && ch.role === 'admin') || perm('chat', 'manage');
  return `<div class="rec callcard ${live ? 'live' : ''}"><span class="pp-lead sm ${live ? 'lime' : 'sage'}">${icon('phone')}</span><div class="grow"><b style="font-weight:500">${c.mode === 'voice' ? 'Voice' : 'Video'} call</b> ${live ? spill('Live', 'ok') : ''}<div class="small muted">${state}</div>${live && c.meet_url ? `<div class="small"><a href="${esc(c.meet_url)}" target="_blank" rel="noopener">${esc((c.meet_url.match(/^https:\/\/([^/]+)/) || [])[1] || 'Meeting link')}</a></div>` : ''}</div>${live ? `<button class="btn sm primary" data-act="call.join" data-id="${c.id}" data-url="${esc(c.meet_url)}">${icon('phone', 'sm')} Join</button>${canEnd ? `<button class="btn sm" data-act="call.end" data-id="${c.id}">End call</button>` : ''}` : ''}</div>`;
}
const callReload = async () => { await DB.reload('messages'); if (!chatRefresh()) render(); };
const callOpen = url => { if (/^https:\/\/(meeting\.zoho\.[a-z.]+|meet\.google\.com)\//.test(url)) window.open(url, '_blank', 'noopener'); };
const CALL_START = 'https://meeting.zoho.com/';

async function chatStartCall() {
  const cur = DB.get('channels', UI.chCur); if (!cur) return;
  if (!canPost(cur)) return toast('You cannot start a call here.', 'bad');
  const live = (CHAT.calls || []).find(c => c.channel_id === cur.id && c.status === 'active');
  if (live) return toast('There is already a call in progress here. Use Join on the call.', 'warn');
  const cfg = CHAT.callCfg || {};
  if (!cfg.auto_link && !cfg.my_room_url) { callOpen(cfg.create_url || CALL_START); return callPasteForm(cur); }      // opened at once, while the click still counts
  const r = await apiAct(() => API.post('/chat/channels/' + cur.id + '/calls', { mode: 'video' }), { render: false });
  if (!r) return;
  if (r.needs_link) return callPasteForm(cur);
  callOpen(r.call.meet_url); toast('Call started. The link has been sent to the chat.'); callReload();
}
function callPasteForm(cur) {
  openForm({ title: 'Start a Zoho Meeting call', submit: 'Start call and send the link', fields: [
    { t: 'html', html: '<p>Zoho Meeting has opened in a new tab. Copy your <b>meeting room link</b> from it (it looks like <code>meeting.zoho.com/meeting/join?key=...</code>) and paste it below. The link is sent to this conversation, and everyone gets a Join button.</p><p class="small muted" style="margin-top:6px">Nothing opened? <a href="' + (((CHAT.callCfg || {}).create_url) || CALL_START) + '" target="_blank" rel="noopener">Open Zoho Meeting</a>.</p>' },
    { n: 'url', l: 'Zoho Meeting link', req: true, ph: 'https://meeting.zoho.com/meeting/join?key=...', vf: v => /^https:\/\/(meeting\.zoho\.[a-z.]+|meet\.google\.com)\//i.test(v.trim()) ? '' : 'Paste a Zoho Meeting link (meeting.zoho.com)' },
    { n: 'mode', l: 'Kind of call', t: 'select', blank: false, o: [['video', 'Video call'], ['voice', 'Voice only (cameras off)']] },
    { n: 'remember', t: 'check', l: 'Remember this as my meeting room, so next time one click starts the call' }], vals: { mode: 'video', remember: true },
    onSubmit: v => { apiAct(() => API.post('/chat/channels/' + cur.id + '/calls', { mode: v.mode, meet_url: v.url.trim(), remember: !!v.remember }), { render: false }).then(async r => { if (r && r.call) { if (v.remember) CHAT.callCfg = await API.maybe('/chat/calls/config'); toast('Call started. The link has been sent to the chat.'); callReload(); } }); } });
}
/* A person's own meeting room link: saved once, used for every call they start. */
ACT['call.room'] = async () => {
  CHAT.callCfg = await API.maybe('/chat/calls/config'); const cfg = CHAT.callCfg || {};
  openForm({ title: 'My meeting room', submit: 'Save', vals: { url: cfg.my_room_url || '' }, fields: [
    { t: 'html', html: '<p>Paste your Zoho Meeting room link. When you press Call in a conversation, this link is posted there and the call starts with one click. ' + (cfg.auto_link ? 'Your administrator has also connected Zoho, so new meetings can be made for you; the saved link is then not needed.' : '') + '</p><p class="small muted" style="margin-top:6px"><a href="' + (cfg.create_url || CALL_START) + '" target="_blank" rel="noopener">Open Zoho Meeting</a> to copy it. Leave the box empty to remove it.</p>' },
    { n: 'url', l: 'Zoho Meeting room link', ph: 'https://meeting.zoho.com/meeting/join?key=...', vf: v => !v || /^https:\/\/meeting\.zoho\.[a-z.]+\//i.test(v.trim()) ? '' : 'Paste a Zoho Meeting link (meeting.zoho.com)' }],
    onSubmit: v => { apiAct(() => API.put('/chat/calls/my-room', { meet_url: v.url.trim() || null }), { render: false, ok: v.url.trim() ? 'Meeting room saved' : 'Meeting room removed' }).then(async r => { if (r) CHAT.callCfg = await API.maybe('/chat/calls/config'); }); } });
};
ACT['call.join'] = el => {
  callOpen(el.dataset.url);            // open first, then record the join
  apiAct(() => API.post('/chat/calls/' + el.dataset.id + '/join', {}), { render: false }).then(r => { if (r) callReload(); });
};
ACT['call.end'] = el => confirmDlg('End this call for everyone? A note that it ended is added to the conversation.', () => { apiAct(() => API.post('/chat/calls/' + el.dataset.id + '/end', {}), { render: false, ok: 'Call ended' }).then(r => { if (r) callReload(); }); }, { yes: 'End call', title: 'End call', danger: true });
