'use strict';
/* Tri-Connect people directory: everyone in the company with their photo, role and department; open a person for details, message or call. */

const personPic = (u, cls = '') => `<div class="profpic sm ${cls}"><span>${esc(initials(u.name))}</span>${u.photo ? `<img data-auth-src="/files/${esc(u.photo)}/download" alt="${esc(u.name)}">` : ''}</div>`;
const dirPeople = () => coUsers().filter(u => !u.off).sort(by(u => u.name));

/* The directory is a pop-up inside Tri-Connect (open it from "Directory" in the channel list). Pressing a person opens their details in a drawer. */
function dirList() {
  const all = dirPeople(); const q = (UI.dirQ || '').toLowerCase(); const dep = UI.dirDept || '';
  const list = all.filter(u => (!dep || u.dept === dep) && (!q || [u.name, u.title, u.dept, u.email].some(x => String(x || '').toLowerCase().includes(q))));
  const row = u => `<div class="dirrow" data-act="dir.open" data-id="${u.id}" role="button" tabindex="0">${personPic(u, 'xs')}<span class="pdot ${presence(u.id) === 'online' ? 'on' : ''}"></span><div class="dm"><b>${esc(u.name)}</b><span>${esc(u.title || '')}${u.dept ? ' · ' + esc(u.dept) : ''}</span></div><div class="pq"><button class="iconbtn" data-act="dir.msg" data-id="${u.id}" aria-label="Message ${esc(u.name)}" title="Message">${icon('chat', 'sm')}</button><button class="iconbtn" data-act="dir.call" data-id="${u.id}" aria-label="Call ${esc(u.name)}" title="Call">${icon('phone', 'sm')}</button></div></div>`;
  return `<p class="small muted" style="margin:0 2px 10px">${list.length} ${list.length === 1 ? 'person' : 'people'}${dep ? ' in ' + esc(dep) : ''}</p><div class="dirgrid">${list.map(row).join('') || emptyState('No one matches that search.', 'users')}</div>`;
}
function dirPop() {
  UI.dirQ = ''; UI.dirDept = ''; const depts = uniq(dirPeople().map(u => u.dept).filter(Boolean)).sort();
  openModal({ title: 'Directory', wide: true, live: false, body: `<div class="row" style="gap:10px;margin-bottom:12px"><label class="chip" style="flex:1">${icon('search', 'sm')}<input id="dirq" type="search" placeholder="Search by name, role or department" aria-label="Search people" data-live="dir.q" autocomplete="off"></label><label class="chip"><select data-on="dir.dept" aria-label="Department">${opts(depts, '', 'All departments')}</select></label></div><div id="dirlist">${dirList()}</div>`, foot: '<button class="btn" data-act="ov.close">Close</button>' });
  setTimeout(() => { const n = $('#dirq'); if (n) n.focus(); }, 50);
}
const dirRepaint = () => { const b = $('#dirlist'); if (b) b.innerHTML = dirList(); };
ACT['dir.pop'] = () => dirPop();
ACT['dir.q'] = el => { UI.dirQ = el.value; dirRepaint(); };
ACT['dir.dept'] = el => { UI.dirDept = el.value; dirRepaint(); };

/* A person: photo, role, contact details; Message and Call; HR profile for people who may see it. */
function dirOpen(id) {
  openDrawer(() => {
    const u = userById(id); if (!u) return null; const self = u.id === SESS.uid; const boss = u.manager ? userById(u.manager) : null;
    const hr = u.employeeId && can('hr.view') ? `<a class="btn" href="#/hr/employee/${u.employeeId}" data-act="ov.close">${icon('user', 'sm')} HR Profile</a>` : '';
    const acts = self ? '' : `<button class="btn primary" data-act="dir.msg" data-id="${u.id}">${icon('chat', 'sm')} Message</button><button class="btn" data-act="dir.call" data-id="${u.id}">${icon('phone', 'sm')} Call</button>`;
    return { title: esc(u.name), body: `<div class="dir-hero">${personPic(u, 'lg')}<div><b class="dn">${esc(u.name)}</b><div class="muted">${esc(u.title || '')}</div><div class="chips" style="margin-top:8px">${u.dept ? `<span class="pill mute nodot">${esc(u.dept)}</span>` : ''}${presence(u.id) === 'online' ? spill('Online', 'ok') : ''}</div></div></div>
      <div class="row wrap" style="margin:14px 0">${acts}${u.email ? `<a class="btn" href="mailto:${esc(u.email)}">${icon('mail', 'sm')} Email</a>` : ''}${u.phone ? `<a class="btn" href="tel:${esc(u.phone)}">${icon('phone', 'sm')} Phone</a>` : ''}${hr}</div>
      ${kv([['Role', esc(u.title || '—')], ['Department', esc(u.dept || '—')], ['Email', u.email ? `<a href="mailto:${esc(u.email)}">${esc(u.email)}</a>` : '—'], ['Phone', u.phone ? `<a href="tel:${esc(u.phone)}">${esc(u.phone)}</a>` : '—'], ['Works from', esc(u.location || '—')], ['Reports to', boss ? `<a href="#" data-act="dir.open" data-id="${boss.id}">${esc(boss.name)}</a>` : '—'], ['Joined', u.joined ? esc(fmtDate(u.joined)) : '—']])}`,
      foot: '<button class="btn" data-act="ov.close">Close</button>' };
  });
}
ACT['dir.open'] = (el, ev) => { if (ev && ev.target.closest('.pq')) return; dirOpen(el.dataset.id); };
/* Opens (or creates) the one-to-one conversation with a person and goes to it. */
async function dirConversation(id) {
  const c = await apiAct(() => API.post('/chat/conversations', { user_ids: [id] }), { reload: ['channels', 'messages'], render: false }); if (!c) return null;
  await DB.ensure(['channels']); UI.chCur = c.id; UI.thread = null; closeAllOverlays(); return c;
}
ACT['dir.msg'] = async el => { const c = await dirConversation(el.dataset.id); if (!c) return; if (location.hash === '#/chat') render(); else location.hash = '#/chat'; };
ACT['dir.call'] = async el => { const c = await dirConversation(el.dataset.id); if (!c) return; if (location.hash === '#/chat') render(); else location.hash = '#/chat'; setTimeout(() => chatStartCall(), 900); };
