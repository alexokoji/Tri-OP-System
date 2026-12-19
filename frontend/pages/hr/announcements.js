'use strict';
/* ----- announcements (HR-10) ----- */
function hrAnnouncements() {
  const list = DB.q('announcements').sort(by(a => a.ts, -1)); const total = DB.q('employees').filter(e => e.status === 'Active').length; const can_ = can('announce.post') || can('chat.announce');
  const mineAck = a => DB.q('acks').some(x => x.annId === a.id && x.userId === SESS.uid);
  const waiting = list.filter(a => a.ack && !mineAck(a)).length;
  const cards = list.map(a => { const acks = DB.q('acks').filter(x => x.annId === a.id); const mine = acks.some(x => x.userId === SESS.uid); const rc = a.ackCount ?? acks.length; const aud = a.audience || total;
    const mineOrAll = can_ && (!a.priv || a.by === SESS.uid); const rec = ((can_ || hrW()) && (!a.priv || a.by === SESS.uid) ? `<button class="btn sm" data-act="ann.receipts" data-id="${a.id}">${icon('eye', 'sm')} Read receipts · ${rc}/${aud}</button>` : '') + (mineOrAll ? `<button class="iconbtn" data-act="ann.del" data-id="${a.id}" aria-label="Delete" title="Delete">${icon('trash', 'sm')}</button>` : '');
    return card(esc(a.title) + (a.priv ? ` <span class="pill info" style="margin-left:6px">${a.by === SESS.uid ? 'Private · to ' + esc(a.to.join(', ')) : 'Private message to you'}</span>` : ''), `<div class="pp-text">${esc(a.body)}</div><div class="pp-foot"><span class="by">${pplLead(userName(a.by) === '—' ? (a.byName || '?') : userName(a.by), 'sm')}<span>${esc(a.byName || userName(a.by))} · ${fmtDate(isoDate(a.ts))}</span></span><span class="sp"></span>${a.ack ? (mine ? spill('You acknowledged', 'ok') : `<button class="btn primary sm" data-act="ann.ack" data-id="${a.id}">${icon('check', 'sm')} I have read and understood</button>`) : '<span class="pill mute">No acknowledgement needed</span>'}</div>`, { ic: 'mail', acts: rec }); }).join('');
  return pplKpis([
    tile({ cls: 'lime', ic: 'mail', title: 'Announcements', value: list.length, delta: monthDelta(list, a => a.ts), sub: list[0] ? 'Latest ' + fmtDate(isoDate(list[0].ts)) : 'None published yet' }),
    tile({ cls: 'dark', ic: 'bell', title: 'Waiting for you', value: waiting, sub: waiting ? 'Please read and acknowledge' : 'You are up to date' }),
    tile({ cls: '', ic: 'shield', title: 'Need acknowledgement', value: list.filter(a => a.ack).length, sub: 'Policy notices with read receipts' }),
  ]) + (can_ ? `<div class="pp-bar"><span class="sp"></span><button class="btn" data-act="ann.msg">${icon('mail', 'sm')} Send Message</button><button class="btn primary" data-act="ann.new">${icon('plus', 'sm')} New announcement</button></div>` : '') + `<div class="stack">${cards || card('Announcements', pplEmpty('No announcements yet. Published notices appear here.', 'mail'), { ic: 'mail' })}</div>`;
}
/* One form for a notice to everyone, to one department, or a private message to named people (opened from here or from a person's profile). */
const annCan = () => can('announce.post') || can('chat.announce');
function annForm(to, aud) {
  const people = DB.q('employees').filter(e => e.userId && e.userId !== SESS.uid && e.status !== 'Exited').sort(by(e => e.name)).map(e => [e.userId, e.name + (e.dept ? ' · ' + e.dept : '')]);
  openForm({ title: to ? 'Message ' + (userName(to) || 'employee') : aud === 'people' ? 'Send message' : 'New announcement', wide: true, fields: [
    { n: 'aud', l: 'Send to', t: 'select', blank: false, reform: true, o: [['all', 'Everyone'], ['dept', 'One department'], ['people', 'Specific people (private)']], hint: 'A private message is seen only by the people you choose, not by the rest of the company.' },
    { n: 'dept', l: 'Department', t: 'select', o: DB.q('depts').map(d => d.name), show: v => v.aud === 'dept' },
    { n: 'people', l: 'People', t: 'multi', o: people, show: v => v.aud === 'people' },
    { n: 'title', l: 'Title', req: true }, { n: 'body', l: 'Message', t: 'textarea', req: true },
    { n: 'ack', l: 'Ask them to confirm they have read it (read receipts)', t: 'check' }],
    vals: { aud: to || aud === 'people' ? 'people' : 'all', people: to ? [to] : [], ack: !to && aud !== 'people' }, submit: 'Send',
    onSubmit: v => {
      const priv = v.aud === 'people'; const ids = priv ? (v.people || []) : [];
      if (priv && !ids.length) { toast('Choose at least one person.', 'warn'); return false; }
      const deptId = v.aud === 'dept' ? DB.q('depts').find(d => d.name === v.dept)?.id : undefined;
      if (v.aud === 'dept' && !deptId) { toast('Choose a department.', 'warn'); return false; }
      apiAct(async () => {
        const r = await API.post('/hr/announcements', { title: v.title, body: v.body, requires_ack: !!v.ack, ...(priv ? { recipient_ids: ids } : deptId ? { department_id: deptId } : {}) });
        if (v.aud === 'all' && perm('chat', 'announce')) { const ch = (await API.list('/chat/channels')).find(c => c.system_key === 'announcements'); if (ch) await API.post('/chat/channels/' + ch.id + '/messages', { body: v.title + '\n' + v.body }).catch(e => console.warn('Announcement not posted to chat', e)); }
        return r;
      }, { reload: ['announcements', 'acks'], ok: priv ? (ids.length === 1 ? 'Message sent to ' + userName(ids[0]) : 'Message sent to ' + ids.length + ' people') : v.aud === 'dept' ? 'Published to ' + v.dept : 'Published to all staff' });
    } });
}
ACT['ann.new'] = () => annForm();
ACT['ann.to'] = el => annForm(el.dataset.uid);
ACT['ann.msg'] = () => annForm(null, 'people');
ACT['ann.ack'] = el => apiAct(() => API.post('/hr/announcements/' + el.dataset.id + '/acknowledge'), { reload: ['announcements', 'acks'] });
ACT['ann.receipts'] = async el => { const a = DB.get('announcements', el.dataset.id); let r; try { r = await API.get('/hr/announcements/' + a.id + '/receipts'); } catch (e) { return toast(e.message, 'bad'); } const acks = r.acknowledged_by || []; const pend = r.outstanding || []; openModal({ title: 'Read receipts · ' + esc(a.title), body: `<div class="pp-sec" style="margin-top:0"><h4 class="small muted" style="margin-bottom:6px">Acknowledged (${acks.length})</h4>${acks.map(x => lrow({ lead: initials(userName(x.id)), tone: pplTone(userName(x.id)), title: esc(userName(x.id)), time: fmtDT(ms(x.acknowledged_at)) })).join('') || pplEmpty('Nobody has acknowledged yet.', 'eye')}<h4 class="small muted" style="margin:14px 0 6px">Not yet (${pend.length})</h4>${pend.map(u => lrow({ lead: initials(userName(u.id)), tone: pplTone(userName(u.id)), title: esc(userName(u.id)), right: '<span class="pill mute">Not yet</span>' })).join('') || pplEmpty('Everyone has acknowledged.', 'check')}</div>`, live: false }); };

ACT['ann.del'] = el => { const a = DB.get('announcements', el.dataset.id); if (!a) return; confirmDlg(`Delete <b>${esc(a.title)}</b>? It disappears for everyone. The record is kept for the audit trail.`, () => apiAct(() => API.del('/hr/announcements/' + a.id), { reload: ['announcements', 'acks'], ok: 'Deleted' }), { title: 'Delete ' + (a.priv ? 'message' : 'announcement'), yes: 'Delete', danger: true }); };
