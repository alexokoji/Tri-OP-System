'use strict';
/* Calls in chat (CHAT-09): a Google Meet link shared into the conversation as a call card that everyone can join with one click.
   With Google Calendar set up on the server the link is made for you; otherwise Meet opens, you start the meeting and paste its link back. */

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
  return `<div class="rec" style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;border-left-color:${live ? 'var(--forest)' : 'var(--line)'}"><span>${icon('phone')}</span><div class="grow"><b style="font-weight:500">${c.mode === 'voice' ? 'Voice' : 'Video'} call</b> ${live ? spill('Live', 'ok') : ''}<div class="small muted">${state}</div></div>${live ? `<button class="btn sm primary" data-act="call.join" data-id="${c.id}" data-url="${esc(c.meet_url)}">${icon('phone', 'sm')} Join</button>${canEnd ? `<button class="btn sm" data-act="call.end" data-id="${c.id}">End call</button>` : ''}` : ''}</div>`;
}
const callReload = () => apiAct(async () => { await DB.reload('messages'); }, { render: false }).then(() => { if (typeof chatRefresh === 'function' && !chatRefresh()) render(); });
const callOpen = url => { if (/^https:\/\/meet\.google\.com\//.test(url)) window.open(url, '_blank', 'noopener'); };

async function chatStartCall() {
  const cur = DB.get('channels', UI.chCur); if (!cur) return;
  if (!canPost(cur)) return toast('You cannot start a call here.', 'bad');
  const live = (CHAT.calls || []).find(c => c.channel_id === cur.id && c.status === 'active');
  if (live) return toast('There is already a call in progress here. Use Join on the call.', 'warn');
  const manual = !CHAT.callCfg || !CHAT.callCfg.auto_link;
  if (manual) { callOpen('https://meet.google.com/new'); return callPasteForm(cur); }      // opened at once, while the click still counts
  const r = await apiAct(() => API.post('/chat/channels/' + cur.id + '/calls', { mode: 'video' }), { render: false });
  if (!r) return;
  if (r.needs_link) return callPasteForm(cur);
  callOpen(r.call.meet_url); toast('Call started. Everyone in the conversation can join from the call card.'); callReload();
}
function callPasteForm(cur) {
  openForm({ title: 'Start a call', submit: 'Share the call', fields: [
    { t: 'html', html: '<p>Google Meet has opened in a new tab. Start the meeting there, copy its link (it looks like <code>meet.google.com/abc-defg-hij</code>) and paste it below. Everyone in this conversation then gets a Join button.</p><p class="small muted" style="margin-top:6px">Nothing opened? <a href="https://meet.google.com/new" target="_blank" rel="noopener">Open Google Meet</a>.</p>' },
    { n: 'url', l: 'Meet link', req: true, ph: 'https://meet.google.com/abc-defg-hij' },
    { n: 'mode', l: 'Kind of call', t: 'select', blank: false, o: [['video', 'Video call'], ['voice', 'Voice only (cameras off)']] }], vals: { mode: 'video' },
    onSubmit: v => { apiAct(() => API.post('/chat/channels/' + cur.id + '/calls', { mode: v.mode, meet_url: v.url.trim() }), { render: false }).then(r => { if (r && r.call) { toast('Call shared'); callReload(); } }); } });
}
ACT['call.join'] = el => {
  callOpen(el.dataset.url);            // open first, then record the join
  apiAct(() => API.post('/chat/calls/' + el.dataset.id + '/join', {}), { render: false }).then(r => { if (r) callReload(); });
};
ACT['call.end'] = el => confirmDlg('End this call for everyone? A note that it ended is added to the conversation.', () => { apiAct(() => API.post('/chat/calls/' + el.dataset.id + '/end', {}), { render: false, ok: 'Call ended' }).then(r => { if (r) callReload(); }); }, { yes: 'End call', title: 'End call', danger: true });
