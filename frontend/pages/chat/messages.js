'use strict';
const canDelMsg = (m, c) => m.by === SESS.uid || (c && c.type !== 'dm' && (c.role === 'admin' || (perm('chat', 'manage') && ['public', 'private'].includes(c.kind))));
function renderMsg(m, inThread) {
  const reps = inThread ? 0 : m.replies || 0; const mine = m.by === SESS.uid; const c = DB.get('channels', m.ch); const rx = (m.rx || []).filter(r => r.count); const live = !m.deleted;
  const files = f => /^image\//.test(f.type) && f.url.startsWith('/files/') ? `<img class="pic" data-src="${esc(f.url)}" alt="${esc(f.name)}" data-act="chat.file" data-url="${esc(f.url)}" data-name="${esc(f.name)}" data-type="${esc(f.type)}" title="Open ${esc(f.name)}">` : `<a class="attach" href="#" data-act="chat.file" data-url="${esc(f.url)}" data-name="${esc(f.name)}" data-type="${esc(f.type)}">${icon('file', 'sm')} ${esc(f.name)}</a>`;
  return `<div class="msg ${mine ? 'mine' : ''} ${m.pinned ? 'pinned' : ''}" data-m="${m.id}">${pplLead(m.byName || userName(m.by), 'sm')}<div class="bd"><div class="nm"><b>${esc(m.byName || userName(m.by))}</b><span>${fmtTime(m.ts)}${new Date(m.ts).toDateString() !== new Date().toDateString() ? ' · ' + fmtDate(isoDate(m.ts)) : ''}${m.edited ? ' · edited' : ''}${m.pinned ? ' · pinned' : ''}</span>${live ? `<span class="ma">${EMOJI.slice(0, 3).map(e => `<button data-act="chat.react" data-id="${m.id}" data-e="${e}" aria-label="React ${e}">${e}</button>`).join('')}${inThread ? '' : `<button data-act="chat.thread" data-id="${m.id}">Reply</button>`}${perm('tasks', 'create') ? `<button data-act="msg.task" data-id="${m.id}">To task</button>` : ''}${!m.thread && c && canPin(c) ? `<button data-act="msg.pin" data-id="${m.id}">${m.pinned ? 'Unpin' : 'Pin'}</button>` : ''}${mine && m.kind !== 'system' ? `<button data-act="msg.edit" data-id="${m.id}">Edit</button>` : ''}${canDelMsg(m, c) ? `<button data-act="msg.del" data-id="${m.id}">Delete</button>` : ''}</span>` : ''}</div><div class="tx${live ? '' : ' muted'}">${m.call && live ? esc(callText(m.call)) : mentionHtml(m.text).replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1" target="_blank" rel="noopener">$1</a>')}</div>${(m.files || []).map(files).join('')}${m.call && live ? callCard(m.call) : ''}${m.rec ? recCard(m.rec) : ''}${rx.length ? `<div class="rx">${rx.map(r => `<button class="${r.mine ? 'me' : ''}" data-act="chat.react" data-id="${m.id}" data-e="${r.emoji}">${r.emoji} ${r.count}</button>`).join('')}</div>` : ''}${reps ? `<a href="#" data-act="chat.thread" data-id="${m.id}" class="small">${reps} repl${reps > 1 ? 'ies' : 'y'}</a>` : ''}</div></div>`;
}
const msgsHtml = (list, inThread) => list.map(m => renderMsg(m, inThread)).join('') || `<div class="empty">${icon('chat')}<div>No messages yet. Say hello.</div></div>`;
function recCard(r) { const m = { task: ['tasks', t => t.title, id => '#/work/tasks?t=' + id], project: ['projects', p => p.name, id => '#/work/project/' + id], client: ['clients', c => c.name, id => '#/crm/client/' + id], ticket: ['tickets', t => t.no + ' · ' + t.subject, id => '#/cx/tickets?t=' + id], sale: ['sales', s => s.no, id => '#/crm/sales?s=' + id], lead: ['leads', l => l.name, id => '#/crm/leads?l=' + id] }[r.type]; if (!m) return ''; const rec = DB.get(m[0], r.id); const label = rec ? m[1](rec) : r.label; return label ? `<a class="rec" href="${m[2](r.id)}"><b style="font-weight:500">${esc(cap(r.type))}</b> · ${esc(label)}</a>` : ''; }
/* Redraws the open channel's messages (and thread) in place, so the composer keeps what is being typed. */
function chatRefresh() {
  const el = $('#msgs'); if (!el) return false; const cur = DB.get('channels', UI.chCur); if (!cur) return false;
  if (($('#chsearch')?.value || '').trim().length < 2) { const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 80; el.innerHTML = msgsHtml(DB.q('messages').filter(m => m.ch === cur.id && !m.thread).sort(by(m => m.ts))); if (atBottom) el.scrollTop = el.scrollHeight; }
  const th = $('#thrmsgs'); const thr = UI.thread && DB.get('messages', UI.thread);
  if (th && thr) { const atB = th.scrollHeight - th.scrollTop - th.clientHeight < 80; th.innerHTML = msgsHtml([thr], true) + msgsHtml(DB.q('messages').filter(m => m.thread === thr.id).sort(by(m => m.ts)), true); if (atB) th.scrollTop = th.scrollHeight; }
  chatImgs($('.chat')); return true;
}
ACT['chat.open'] = el => { UI.chCur = el.dataset.id; UI.thread = null; if (ROUTE.parts[1] || ROUTE.q.c) location.hash = '#/chat'; else render(); };
/* Do not disturb (CHAT-06): stored on the server for the person; while it is on their chat alerts are held back (the messages still arrive). */
const chatDnd = () => CHAT.dnd || { enabled: false, active: false, until: null, quiet_from: null, quiet_to: null };
function chatDndNote() {
  const d = chatDnd(); const bits = [];
  if (d.enabled && d.active) bits.push(d.until ? 'On until ' + fmtTime(ms(d.until)) : 'On until you switch it off');
  if (d.quiet_from) bits.push('Quiet hours ' + d.quiet_from + ' to ' + d.quiet_to);
  return bits.join(' · ') || 'Alerts for new messages are on.';
}
const chatDndSave = (body, ok) => apiAct(async () => { CHAT.dnd = await API.put('/chat/dnd', body); return CHAT.dnd; }, { ok, render: false }).then(r => { if (r) { chatListRefresh(); } else chatListRefresh(); });
ACT['chat.dnd'] = el => {
  if (!el.checked) return chatDndSave({ enabled: false }, 'Do not disturb is off. You will be notified of new messages again.');
  el.checked = false; ACT['chat.dndset'](true);
};
ACT['chat.dndset'] = turnOn => {
  const d = chatDnd();
  openForm({ title: 'Do not disturb', fields: [
    { n: 'on', l: 'Hold back chat alerts now', t: 'check', reform: true },
    { n: 'for', l: 'For how long', t: 'select', blank: false, show: v => v.on, o: [['30', '30 minutes'], ['60', '1 hour'], ['240', '4 hours'], ['tomorrow', 'Until tomorrow morning (08:00)'], ['off', 'Until I switch it off']] },
    { n: 'qf', l: 'Quiet hours from (every day)', t: 'time', half: true }, { n: 'qt', l: 'Quiet hours until', t: 'time', half: true, hint: 'Leave both empty for no daily quiet hours. Messages still arrive; only the alerts are held back.' },
  ], vals: { on: turnOn === true || (d.active && d.enabled), for: '60', qf: d.quiet_from || '', qt: d.quiet_to || '' }, submit: 'Save', onSubmit: v => {
    if (!!v.qf !== !!v.qt) { toast('Give both the start and the end of the quiet hours, or leave both empty.', 'bad'); return false; }
    const body = { enabled: !!v.on, quiet_from: v.qf || null, quiet_to: v.qt || null };
    if (v.on && /^\d+$/.test(v.for)) body.minutes = +v.for;
    else if (v.on && v.for === 'tomorrow') { const t = new Date(); t.setDate(t.getDate() + 1); t.setHours(8, 0, 0, 0); body.until = t.toISOString(); }
    chatDndSave(body, v.on ? 'Do not disturb is on' : 'Settings saved');
  } });
};
ACT['chat.mute'] = el => { const c = DB.get('channels', el.dataset.id); apiAct(() => API.put('/chat/channels/' + c.id + '/mute', { muted: !c.muted }), { reload: ['channels'], ok: c.muted ? 'Channel unmuted' : 'Channel muted' }).then(() => refreshCounters(true)); };
ACT['chat.closethr'] = () => { UI.thread = null; render(); };
ACT['chat.thread'] = el => { UI.thread = el.dataset.id; render(); };
ACT['chat.meet'] = () => chatStartCall();
ACT['chat.attach'] = () => $('#chfile').click();
/* Files are uploaded straight away and attached to the next message by reference. */
let PENDING = [];
const showPending = () => { const p = $('#pending'); if (p) p.innerHTML = PENDING.map(p => '📎 ' + esc(p.name) + (p.id ? '' : ' (uploading…)')).join(' · ') + (PENDING.length && PENDING.every(p => p.id) ? ' (attached)' : ''); };
document.addEventListener('change', async e => {
  if (!e.target.matches?.('[data-chfile]')) return; const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  if (PENDING.length >= 5) return toast('Attach at most five files to a message.', 'bad');
  const p = { name: f.name, id: null }; PENDING.push(p); showPending();
  try { const r = await API.upload(f); p.id = r.id; p.name = r.name; } catch (err) { PENDING = PENDING.filter(x => x !== p); toast(err.message || 'Could not upload the file', 'bad'); }
  showPending();
});
let SENDING = false;
async function postMsg(ch, text, extra = {}, reload = []) {
  if (SENDING) return; SENDING = true;
  try { return await apiAct(() => API.post('/chat/channels/' + ch + '/messages', { body: text, mentions: mentionIds(text).filter(i => i !== SESS.uid), ...extra }), { reload: ['messages', ...reload] }); } finally { SENDING = false; }
}
ACT['chat.send'] = async () => {
  const t = $('#composer'); const v = t.value.trim(); if (!v && !PENDING.length) return; const cur = DB.get('channels', UI.chCur); if (!canPost(cur)) return toast('You cannot post here.', 'bad');
  if (PENDING.some(p => !p.id)) return toast('Wait for the file to finish uploading.', 'warn');
  const r = await postMsg(cur.id, v || '(file)', PENDING.length ? { attachments: PENDING.map(p => ({ file_id: p.id })) } : {}, cur.member ? [] : ['channels']); if (r) { PENDING = []; const c = $('#composer'); if (c) c.value = ''; }
};
ACT['chat.reply'] = async el => { const t = $('#thrcomposer'); const v = t.value.trim(); if (!v) return; const p = DB.get('messages', el.dataset.id); const r = await postMsg(p.ch, v, { parent_id: p.id }); if (r) { const c = $('#thrcomposer'); if (c) c.value = ''; } };
document.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && e.target.id === 'composer') { e.preventDefault(); ACT['chat.send'](); } if (e.key === 'Enter' && !e.shiftKey && e.target.id === 'thrcomposer') { e.preventDefault(); ACT['chat.reply']({ dataset: { id: UI.thread } }); } });
ACT['chat.react'] = el => { const m = DB.get('messages', el.dataset.id); const e = el.dataset.e; const on = !(m.rx || []).some(r => r.emoji === e && r.mine); apiAct(() => on ? API.post('/chat/messages/' + m.id + '/reactions', { emoji: e }) : API.del('/chat/messages/' + m.id + '/reactions', { body: { emoji: e } }), { reload: ['messages'] }); };
ACT['msg.edit'] = el => { const m = DB.get('messages', el.dataset.id); askText('Edit message', 'Message', n => { apiAct(() => API.patch('/chat/messages/' + m.id, { body: n, mentions: mentionIds(n).filter(i => i !== SESS.uid) }), { reload: ['messages'], ok: 'Message updated' }); }, { vals: { v: m.text }, submit: 'Save' }); };
ACT['msg.del'] = el => confirmDlg('Delete this message?', () => { apiAct(() => API.del('/chat/messages/' + el.dataset.id), { reload: ['messages'], ok: 'Message deleted' }); }, { danger: true });
ACT['msg.pin'] = el => { const m = DB.get('messages', el.dataset.id); apiAct(() => m.pinned ? API.del('/chat/messages/' + m.id + '/pin') : API.post('/chat/messages/' + m.id + '/pin'), { reload: ['messages'], ok: m.pinned ? 'Message unpinned' : 'Message pinned' }); };
const TASK_PRIORITY = { Low: 'low', Medium: 'normal', High: 'high', Urgent: 'urgent' };
/* The server creates the task (linked back to the message) and posts a note in the thread; priority, start and description follow as an edit. */
ACT['msg.task'] = async el => {
  const m = DB.get('messages', el.dataset.id); await DB.ensure(['projects']); const desc = 'From chat: ' + m.text;
  openForm({ title: 'Turn message into a task', fields: taskFields(), vals: { title: m.text.slice(0, 80), desc, assignee: SESS.uid, priority: 'Medium', due: addDays(today(), 3) }, onSubmit: v => {
    apiAct(async () => {
      const t = await API.post('/chat/messages/' + m.id + '/task', { title: v.title, assignee_id: v.assignee || undefined, project_id: v.project || undefined, due_at: v.due ? new Date(v.due + 'T17:00:00').toISOString() : undefined });
      const patch = { ...(TASK_PRIORITY[v.priority] && v.priority !== 'Medium' ? { priority: TASK_PRIORITY[v.priority] } : {}), ...(v.start ? { start_date: v.start } : {}), ...(v.desc && v.desc !== desc ? { description: v.desc } : {}) };
      if (Object.keys(patch).length) await API.patch('/tasks/' + t.id, patch).catch(() => { });
      return t;
    }, { reload: ['messages', 'tasks'], ok: 'Task created' });
  } });
};
/* Tasks, clients, tickets and sales can be shared into the conversation as a linked record. */
ACT['chat.share'] = async () => {
  await DB.ensure(['tasks', 'projects', 'tickets', 'clients', 'sales']);
  openForm({ title: 'Share a record', fields: [{ n: 'type', l: 'Record type', t: 'select', req: true, reform: true, blank: false, o: [['task', 'Task'], ['client', 'Client'], ['ticket', 'Ticket'], ['sale', 'Sale']].filter(x => !['client', 'sale'].includes(x[0]) || perm('crm', 'view')), v: 'task' }, { n: 'id', l: 'Record', t: 'select', req: true, o: v => v.type === 'client' ? DB.q('clients').map(c => [c.id, c.name]) : v.type === 'ticket' ? DB.q('tickets').map(t => [t.id, t.no + ' · ' + t.subject]) : v.type === 'sale' ? DB.q('sales').map(s => [s.id, s.no]) : visibleTasks().map(t => [t.id, t.title]) }, { n: 'note', l: 'Message (optional)' }], vals: { type: 'task' }, submit: 'Share', onSubmit: v => {
    postMsg(UI.chCur, v.note || 'Shared a ' + v.type, { link: { entity_type: v.type, entity_id: v.id } });
  } });
};
ACT['chat.newch'] = () => openForm({ title: 'New channel', fields: [{ n: 'name', l: 'Name', req: true, ph: 'e.g. velcrest-project' }, { n: 'type', l: 'Visibility', t: 'select', blank: false, o: [['public', 'Public: everyone in the company'], ['private', 'Private: invited members only']] }, { n: 'desc', l: 'Purpose' }, { n: 'members', l: 'Members', t: 'multi', o: coUsers().map(u => [u.id, u.name.split(' ')[0] + ' ' + (u.name.split(' ')[1] || '')[0] + '.']), show: v => v.type === 'private' }], vals: { type: 'public' }, onSubmit: v => { apiAct(() => API.post('/chat/channels', { kind: v.type, name: v.name, topic: v.desc || undefined, member_ids: v.type === 'private' ? (v.members || []).filter(i => i !== SESS.uid) : undefined }).then(c => { UI.chCur = c.id; UI.thread = null; return c; }), { reload: ['channels', 'messages'], ok: c => '#' + c.name + ' created' }); } });
ACT['chat.newdm'] = () => openForm({ title: 'New message', fields: [{ n: 'to', l: 'To (one or more colleagues)', t: 'multi', req: true, o: coUsers().filter(u => u.id !== SESS.uid).map(u => [u.id, u.name]) }], submit: 'Open conversation', onSubmit: v => { apiAct(() => API.post('/chat/conversations', { user_ids: v.to }).then(c => { UI.chCur = c.id; UI.thread = null; return c; }), { reload: ['channels', 'messages'] }); } });
ACT['chat.members'] = async el => {
  const c = DB.get('channels', el.dataset.id); let d; try { d = await API.get('/chat/channels/' + c.id); } catch (e) { return toast(e.message, 'bad'); }
  const had = d.members.map(x => x.id);
  openForm({ title: 'Members of #' + esc(c.name), vals: { m: had }, fields: [{ n: 'm', l: 'Members (company staff only; external guests are not allowed)', t: 'multi', o: coUsers().map(u => [u.id, u.name.split(' ')[0] + ' ' + (u.name.split(' ')[1] || '')[0] + '.']) }], onSubmit: v => {
    const want = v.m || []; const add = want.filter(i => !had.includes(i)); const gone = had.filter(i => !want.includes(i));
    apiAct(async () => { if (add.length) await API.post('/chat/channels/' + c.id + '/members', { user_ids: add }); for (const i of gone) await API.del('/chat/channels/' + c.id + '/members/' + i); }, { reload: ['channels', 'messages'], ok: 'Members updated' });
  } });
};
