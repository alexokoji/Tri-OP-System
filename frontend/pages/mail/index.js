'use strict';
/* Mail: the company's email addresses, read and sent from inside Tri-OP. Inbox, folders, compose, templates; set-up for administrators. */

const MAIL = { box: null, folder: 'inbox', sel: null, msg: null, q: '', unread: false, images: false, c: null, loading: false };
const mailCanSend = () => perm('mail', 'send') && !readOnlyUser();
const mailManage = () => perm('mail', 'manage');
const mailSrv = () => { const s = DB.d.mailServer; return s && !Array.isArray(s) ? s : {}; };
const mailSize = n => n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB';

COLL.mailboxes = async () => (await API.list('/mail/mailboxes')).map(b => ({ ...b, name: b.display_name || b.address }));
COLL.mailboxesAll = async () => mailManage() ? await API.list('/mail/mailboxes/all') : [];
COLL.mailServer = async () => mailManage() ? await API.maybe('/mail/server') : null;
COLL.mailTemplates = async () => API.list('/mail/templates', mailManage() ? { all: 'true' } : undefined);
COLL.mailMsgs = async () => {
  if (!MAIL.box) return [];
  const query = { mailbox_id: MAIL.box, limit: 100 };
  if (MAIL.folder === 'starred') query.starred = 'true'; else query.folder = MAIL.folder;
  if (MAIL.q) query.q = MAIL.q; if (MAIL.unread) query.unread = 'true';
  return API.list('/mail/messages', query);
};
NEEDS.mail = parts => {
  const t = parts[0];
  if (t === 'templates') return ['mailTemplates'];
  if (t === 'mailboxes') return ['mailboxesAll', 'mailServer', 'users'];
  const b = DB.q('mailboxes'); if (b.length && (!MAIL.box || !b.some(x => x.id === MAIL.box))) { MAIL.box = b[0].id; DB.invalidate('mailMsgs'); }
  return ['mailboxes', 'mailMsgs', 'mailTemplates'];
};

/* When a message came in: the time today, the day this year, the full date before that. */
const mailWhen = iso => {
  const d = new Date(iso), n = new Date();
  if (d.toDateString() === n.toDateString()) return d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  return d.getFullYear() === n.getFullYear() ? d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' }) : fmtDate(isoDate(d));
};
const mailWho = a => a ? (a.name ? `${esc(a.name)} <span class="muted">&lt;${esc(a.email)}&gt;</span>` : esc(a.email)) : '';
const mailNames = list => (list || []).map(a => esc(a.name || a.email)).join(', ');

const MAIL_FOLDERS = [['inbox', 'Inbox', 'inbox'], ['starred', 'Starred', 'star'], ['sent', 'Sent', 'send'], ['drafts', 'Drafts', 'edit'], ['trash', 'Bin', 'trash']];
const MAIL_TABS = () => [{ k: 'inbox', l: 'Mail' }, { k: 'templates', l: 'Templates' }, ...(mailManage() ? [{ k: 'mailboxes', l: 'Mailboxes & Server' }] : [])];

PAGES.mail = (parts, q) => {
  const tab = ['templates', 'mailboxes'].includes(parts[0]) ? parts[0] : 'inbox';
  if (tab === 'mailboxes' && !mailManage()) return noAccess('mail');
  const head = pageHead({ title: 'Mail', sub: tab === 'inbox' ? 'The company email addresses you have been given' : tab === 'templates' ? 'Ready-made emails you can start from' : 'The mail server and the email addresses staff can use', acts: tab === 'inbox' && mailCanSend() && DB.q('mailboxes').some(b => b.can_send) ? `<button class="btn primary" data-act="mail.new">${icon('edit', 'sm')} Write</button>` : tab === 'templates' && mailManage() ? `<button class="btn primary" data-act="mail.tpl.new">${icon('plus', 'sm')} New Template</button>` : tab === 'mailboxes' ? `<button class="btn primary" data-act="mail.box.new">${icon('plus', 'sm')} Add Mailbox</button>` : '' });
  const body = tab === 'templates' ? mailTemplatesView() : tab === 'mailboxes' ? mailSetupView() : mailInboxView();
  return sgPage('mailpg pg-mail-' + tab, head + tabs('mail', MAIL_TABS(), tab) + body);
};

/* ---------- the inbox ---------- */
function mailInboxView() {
  const boxes = DB.q('mailboxes');
  if (!boxes.length) return card('', `<div class="empty"><div class="ei">${icon('mail')}</div><h3>No mailbox yet</h3><p>${mailManage() ? 'Add the company email addresses and choose who can use them.' : 'An administrator has not given you a mailbox yet. Ask them to add you to the email addresses you need.'}</p>${mailManage() ? `<a class="btn primary" href="#/mail/mailboxes">${icon('settings', 'sm')} Set up mailboxes</a>` : ''}</div>`);
  const box = boxes.find(b => b.id === MAIL.box) || boxes[0];
  const list = DB.q('mailMsgs');
  const cur = MAIL.msg && MAIL.msg.mailbox && MAIL.msg.mailbox.id === box.id ? MAIL.msg : null;
  const folders = MAIL_FOLDERS.map(([k, l, ic]) => `<a class="mf ${MAIL.folder === k ? 'on' : ''}" href="javascript:void 0" data-act="mail.folder" data-k="${k}">${icon(ic, 'sm')}<span>${l}</span>${k === 'inbox' && box.unread ? `<b class="mn">${box.unread}</b>` : k === 'drafts' && box.drafts ? `<b class="mn dim">${box.drafts}</b>` : ''}</a>`).join('');
  const sync = box.sync_error ? `<div class="mwarn">${icon('alert', 'sm')}<span>${esc(box.sync_error)}</span></div>` : '';
  return `<div class="mailapp ${cur ? 'has-sel' : ''}">
    <aside class="mfold">
      ${boxes.length > 1 ? `<div class="fld"><select data-on="mail.box" aria-label="Mailbox">${boxes.map(b => `<option value="${b.id}" ${b.id === box.id ? 'selected' : ''}>${esc(b.address)}</option>`).join('')}</select></div>` : `<div class="mbx"><b>${esc(box.name)}</b><span>${esc(box.address)}</span></div>`}
      <nav>${folders}</nav>
      <button class="btn sm mrefresh" data-act="mail.sync">${icon('refresh', 'sm')} Check for new mail</button>
      <div class="muted mtime">${box.last_sync_at ? 'Checked ' + mailWhen(box.last_sync_at) : 'Not checked yet'}</div>${sync}
      ${box.can_send ? '' : '<div class="muted mtime">You can read this mailbox but not send from it.</div>'}
    </aside>
    <section class="mlist">
      <div class="msearch"><input type="search" placeholder="Search this mailbox" value="${esc(MAIL.q)}" data-live="mail.search" aria-label="Search mail"><label class="chk"><input type="checkbox" data-on="mail.unreadonly" ${MAIL.unread ? 'checked' : ''}> Unread only</label></div>
      <div class="mitems">${list.length ? list.map(m => mailItem(m)).join('') : `<div class="empty small"><p>${MAIL.q ? 'Nothing matches your search.' : MAIL.folder === 'inbox' ? 'No mail in the inbox.' : 'Nothing here.'}</p></div>`}</div>
    </section>
    <section class="mread">${cur ? mailReading(cur) : `<div class="empty"><div class="ei">${icon('mail')}</div><p>Choose a message to read it.</p></div>`}</section>
  </div>`;
}
function mailItem(m) {
  const out = m.direction === 'out';
  const who = out ? (m.folder === 'drafts' ? 'Draft' : 'To: ' + mailNames(m.to_addrs)) : (m.from_name || m.from_addr || '');
  return `<div class="mi ${!m.is_read && !out ? 'unread' : ''} ${MAIL.sel === m.id ? 'on' : ''}" data-act="mail.open" data-id="${m.id}">
    <div class="mi1"><span class="mwho">${esc(who)}</span><span class="mdate">${mailWhen(m.message_date)}</span></div>
    <div class="mi2"><span class="msub">${esc(m.subject || '(no subject)')}</span>${m.attachment_count ? icon('file', 'sm') : ''}${m.is_starred ? `<span class="mstar">${icon('star', 'sm')}</span>` : ''}${m.status === 'draft' && m.error ? spill('Not sent', 'bad') : ''}</div>
    <div class="mi3">${esc(m.snippet)}</div></div>`;
}

function mailBodyHtml(m) {
  if (m.body_html) {
    const remote = /<img[^>]+src=["']?https?:/i.test(m.body_html);
    const csp = `default-src 'none'; img-src data: ${MAIL.images ? 'https: http:' : ''}; style-src 'unsafe-inline'`;
    const doc = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><base target="_blank"><style>body{font:14px/1.5 Arial,Helvetica,sans-serif;color:#1d2433;margin:12px;word-wrap:break-word}img{max-width:100%;height:auto}</style>${m.body_html}`;
    return `${remote && !MAIL.images ? `<div class="mnote">${icon('eye', 'sm')}<span>Pictures from the internet are hidden to protect your privacy.</span><button class="btn sm" data-act="mail.images">Show pictures</button></div>` : ''}<iframe class="mbody" title="Message" sandbox="allow-popups allow-popups-to-escape-sandbox" referrerpolicy="no-referrer" srcdoc="${esc(doc)}"></iframe>`;
  }
  return `<div class="mtext">${esc(m.body_text || '')}</div>`;
}
function mailReading(m) {
  const draft = m.status === 'draft', out = m.direction === 'out';
  const canSend = m.mailbox.can_send && mailCanSend();
  const acts = draft ? `<button class="btn primary" data-act="mail.editdraft">${icon('edit', 'sm')} Continue writing</button><button class="btn" data-act="mail.del">${icon('trash', 'sm')} Delete</button>`
    : `${canSend ? `<button class="btn primary" data-act="mail.reply">${icon('send', 'sm')} Reply</button><button class="btn" data-act="mail.replyall">Reply all</button><button class="btn" data-act="mail.forward">Forward</button>` : ''}<button class="btn" data-act="mail.star">${icon('star', 'sm')} ${m.is_starred ? 'Unstar' : 'Star'}</button>${m.folder !== 'sent' ? `<button class="btn" data-act="mail.unread">Mark unread</button>` : ''}${m.folder === 'trash' ? `<button class="btn" data-act="mail.restore">Restore</button>` : ''}<button class="btn" data-act="mail.del">${icon('trash', 'sm')} ${m.folder === 'trash' ? 'Delete for good' : 'Delete'}</button>`;
  const atts = (m.attachments || []).map(a => a.too_large ? `<span class="tag" title="Too large to keep">${esc(a.name)} · ${mailSize(a.size)} (not kept)</span>` : `<a class="tag mdl" href="javascript:void 0" data-act="mail.dl" data-i="${a.index}">${icon('download', 'sm')} ${esc(a.name)} · ${mailSize(a.size)}</a>`).join('');
  const thread = (m.thread || []).length ? `<div class="mthread"><b>In this conversation</b>${m.thread.map(t => `<a href="javascript:void 0" data-act="mail.open" data-id="${t.id}"><span>${t.direction === 'out' ? 'You' : esc(t.from_name || t.from_addr || '')}</span><span class="muted">${esc(t.snippet)}</span><span class="mdate">${mailWhen(t.message_date)}</span></a>`).join('')}</div>` : '';
  return `<div class="mrh"><button class="btn sm mback" data-act="mail.back">${icon('x', 'sm')} Close</button><h2>${esc(m.subject || '(no subject)')}</h2>
      <div class="mmeta"><div><b>From</b> ${mailWho({ name: m.from_name, email: m.from_addr })}</div><div><b>To</b> ${mailNames(m.to_addrs)}</div>${(m.cc_addrs || []).length ? `<div><b>Cc</b> ${mailNames(m.cc_addrs)}</div>` : ''}${out && (m.bcc_addrs || []).length ? `<div><b>Bcc</b> ${mailNames(m.bcc_addrs)}</div>` : ''}<div><b>${draft ? 'Saved' : 'Date'}</b> ${esc(new Date(m.message_date).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }))}</div></div>
      ${draft && m.error ? `<div class="mwarn">${icon('alert', 'sm')}<span>${esc(m.error)}</span></div>` : ''}
      <div class="row wrap mact">${acts}</div>${atts ? `<div class="tagrow mattach">${atts}</div>` : ''}</div>
    <div class="mrb">${mailBodyHtml(m)}</div>${thread}`;
}

/* ---------- inbox actions ---------- */
const mailReload = async (opts = {}) => { DB.invalidate(['mailboxes', 'mailMsgs']); if (opts.msg && MAIL.sel) { try { MAIL.msg = await API.get('/mail/messages/' + MAIL.sel); } catch (e) { MAIL.msg = null; MAIL.sel = null; } } await refresh(); };
ACT['mail.box'] = el => { MAIL.box = el.value; MAIL.sel = null; MAIL.msg = null; MAIL.folder = 'inbox'; DB.invalidate('mailMsgs'); refresh(); };
ACT['mail.folder'] = el => { MAIL.folder = el.dataset.k; MAIL.sel = null; MAIL.msg = null; DB.invalidate('mailMsgs'); refresh(); };
let mailSearchT = 0;
ACT['mail.search'] = el => { clearTimeout(mailSearchT); mailSearchT = setTimeout(async () => { MAIL.q = el.value.trim(); DB.invalidate('mailMsgs'); const pos = el.selectionStart; await refresh(); const i = $('.msearch input[type=search]'); if (i) { i.focus(); try { i.setSelectionRange(pos, pos); } catch (e) { } } }, 350); };
ACT['mail.unreadonly'] = el => { MAIL.unread = el.checked; DB.invalidate('mailMsgs'); refresh(); };
ACT['mail.open'] = async el => {
  const id = el.dataset.id; MAIL.sel = id;
  try { MAIL.msg = await API.get('/mail/messages/' + id); } catch (e) { toast(e.message, 'bad'); return; }
  MAIL.images = false; DB.invalidate(['mailboxes']); const row = DB.get('mailMsgs', id); if (row) row.is_read = true;
  await refresh();
};
ACT['mail.back'] = () => { MAIL.sel = null; MAIL.msg = null; refresh(); };
ACT['mail.images'] = () => { MAIL.images = true; refresh(); };
ACT['mail.sync'] = async () => {
  if (!MAIL.box) return; toast('Checking for new mail…');
  try { const r = await API.post('/mail/mailboxes/' + MAIL.box + '/sync', {}); toast(r.error ? r.error : r.new ? `${r.new} new ${r.new === 1 ? 'email' : 'emails'}` : 'No new mail', r.error ? 'bad' : undefined); } catch (e) { toast(e.message, 'bad'); }
  await mailReload();
};
ACT['mail.star'] = async () => { const m = MAIL.msg; if (!m) return; await apiAct(() => API.patch('/mail/messages/' + m.id, { is_starred: !m.is_starred }), { render: false }); m.is_starred = !m.is_starred; await mailReload(); };
ACT['mail.unread'] = async () => { const m = MAIL.msg; if (!m) return; await apiAct(() => API.patch('/mail/messages/' + m.id, { is_read: false }), { render: false }); MAIL.sel = null; MAIL.msg = null; await mailReload(); };
ACT['mail.restore'] = async () => { const m = MAIL.msg; if (!m) return; await apiAct(() => API.patch('/mail/messages/' + m.id, { folder: 'inbox' }), { render: false, ok: 'Restored' }); MAIL.sel = null; MAIL.msg = null; await mailReload(); };
ACT['mail.del'] = () => {
  const m = MAIL.msg; if (!m) return; const final = m.folder === 'trash' || m.status === 'draft';
  const go = async () => { closeAllOverlays(); await apiAct(() => API.del('/mail/messages/' + m.id), { render: false, ok: final ? 'Deleted' : 'Moved to the bin' }); MAIL.sel = null; MAIL.msg = null; await mailReload(); };
  if (final) confirmDlg('Delete this message for good? This cannot be undone.', go, { yes: 'Delete', danger: true }); else go();
};
ACT['mail.dl'] = el => { const m = MAIL.msg; if (!m) return; const a = (m.attachments || [])[+el.dataset.i]; if (a) apiAct(() => hrDownload('/mail/messages/' + m.id + '/attachments/' + a.index, a.name), { render: false }); };

/* ---------- writing ---------- */
const mailSigned = () => company().name;
const mailFill = (text, name) => String(text || '').replace(/\{\{\s*sender_name\s*\}\}/gi, me().name).replace(/\{\{\s*company\s*\}\}/gi, mailSigned()).replace(/\{\{\s*date\s*\}\}/gi, fmtDate(isoDate(new Date()))).replace(/\{\{\s*name\s*\}\}/gi, name || '{{name}}');
const mailFirst = to => { const m = /^\s*"?([^"<,@]+?)"?\s*</.exec(String(to || '')); return m ? m[1].trim().split(/\s+/)[0] : ''; };
const mailAddr = a => a.name ? `${a.name} <${a.email}>` : a.email;
const mailQuote = m => `\n\nOn ${new Date(m.message_date).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' })}, ${m.from_name || m.from_addr} wrote:\n` + String(m.body_text || '').split('\n').map(l => '> ' + l).join('\n');

function mailCompose(o = {}) {
  const boxes = DB.q('mailboxes').filter(b => b.can_send); if (!boxes.length) { toast('You have no mailbox to send from.', 'warn'); return; }
  const tpls = DB.q('mailTemplates').filter(t => t.active);
  const from = o.box || (boxes.find(b => b.id === MAIL.box) || boxes[0]).id;
  MAIL.c = { files: (o.files || []).slice(), replyTo: o.replyTo || null, draftId: o.draftId || null };
  const row = (l, id, v, ph) => `<div class="mrow"><label for="${id}">${l}</label><input id="${id}" value="${esc(v || '')}" placeholder="${esc(ph || '')}" autocomplete="off"></div>`;
  const id = openModal({ title: o.title || 'New Email', wide: true, body: `<div class="mc">
      <div class="mrow"><label for="mc-from">From</label><select id="mc-from">${boxes.map(b => `<option value="${b.id}" ${b.id === from ? 'selected' : ''}>${esc(b.display_name ? b.display_name + ' <' + b.address + '>' : b.address)}</option>`).join('')}</select></div>
      ${row('To', 'mc-to', o.to, 'name@example.com, another@example.com')}
      <div class="mrow mcc ${o.cc || o.bcc ? '' : 'hide'}"><label for="mc-cc">Cc</label><input id="mc-cc" value="${esc(o.cc || '')}" autocomplete="off"></div>
      <div class="mrow mcc ${o.cc || o.bcc ? '' : 'hide'}"><label for="mc-bcc">Bcc</label><input id="mc-bcc" value="${esc(o.bcc || '')}" autocomplete="off"></div>
      ${o.cc || o.bcc ? '' : `<div class="mrow mmore"><label></label><a href="javascript:void 0" data-act="mail.ccshow">Add Cc or Bcc</a></div>`}
      ${row('Subject', 'mc-subject', o.subject)}
      ${tpls.length ? `<div class="mrow"><label for="mc-tpl">Template</label><select id="mc-tpl" data-on="mail.tpl"><option value="">Start from a template (optional)</option>${tpls.map(t => `<option value="${t.id}">${esc((t.category ? t.category + ' · ' : '') + t.name)}</option>`).join('')}</select></div>` : ''}
      <textarea id="mc-body" rows="13" placeholder="Write your message">${esc(o.body || '')}</textarea>
      <div class="row wrap mfiles"><button type="button" class="btn sm" data-act="mail.attach">${icon('upload', 'sm')} Attach a file</button><span id="mc-att"></span></div>
    </div>`,
    foot: `<button class="btn" data-act="mail.discard">Cancel</button><button class="btn" data-act="mail.draft">Save as draft</button><button class="btn primary" data-act="mail.send">${icon('send', 'sm')} Send</button>` });
  MAIL.c.modal = id; mailFiles();
}
const mailFiles = () => { const s = $('#mc-att'); if (s) s.innerHTML = MAIL.c.files.map((f, i) => `<span class="tag">${esc(f.name)} <a href="javascript:void 0" data-act="mail.unattach" data-i="${i}" aria-label="Remove ${esc(f.name)}">×</a></span>`).join(' '); };
ACT['mail.ccshow'] = () => { $$('.mcc').forEach(e => e.classList.remove('hide')); $('.mmore')?.remove(); };
ACT['mail.tpl'] = el => {
  const t = DB.get('mailTemplates', el.value); if (!t) return;
  const name = mailFirst($('#mc-to').value);
  $('#mc-subject').value = mailFill(t.subject, name);
  const body = $('#mc-body'); const at = body.value.search(/\n(?:On [^\n]* wrote:|-{5,} Forwarded message)/);
  body.value = mailFill(t.body, name) + (at >= 0 ? '\n' + body.value.slice(at) : '');
  MAIL.c.tpl = t.id;
};
ACT['mail.attach'] = async () => {
  const f = await uploadPicked(await pickFile('')); if (!f) return;
  if (MAIL.c.files.reduce((a, x) => a + (x.size || 0), f.size_bytes || f.size || 0) > 10 * 1048576) { toast('Attachments can be 10 MB in all.', 'warn'); return; }
  MAIL.c.files.push({ file_id: f.id, name: f.name, size: f.size_bytes || f.size || 0 }); mailFiles();
};
ACT['mail.unattach'] = el => { MAIL.c.files.splice(+el.dataset.i, 1); mailFiles(); };
ACT['mail.discard'] = () => { const b = ($('#mc-body')?.value || '').trim(), t = ($('#mc-to')?.value || '').trim(); if (!b && !t) { closeOverlay(MAIL.c.modal); return; } confirmDlg('Discard this email? What you wrote will be lost. Use "Save as draft" to keep it.', () => { closeAllOverlays(); }, { yes: 'Discard', danger: true }); };
const mailList = v => String(v || '').split(/[,;\n]+/).map(x => x.trim()).filter(Boolean);
function mailPayload() {
  return { mailbox_id: $('#mc-from').value, to: mailList($('#mc-to').value), cc: mailList($('#mc-cc')?.value), bcc: mailList($('#mc-bcc')?.value), subject: $('#mc-subject').value.trim(), body: $('#mc-body').value,
    attachments: MAIL.c.files.map(f => ({ file_id: f.file_id })), ...(MAIL.c.replyTo ? { in_reply_to_id: MAIL.c.replyTo } : {}), ...(MAIL.c.draftId ? { draft_id: MAIL.c.draftId } : {}), ...(MAIL.c.tpl ? { template_id: MAIL.c.tpl } : {}) };
}
ACT['mail.send'] = async () => {
  const p = mailPayload();
  if (!p.to.length) { toast('Add at least one person in To.', 'warn'); return; }
  if (!p.subject && !confirm('Send without a subject?')) return;
  let r; try { r = await API.post('/mail/send', p); } catch (e) { toast(e.message, 'bad'); return; }
  closeAllOverlays(); MAIL.sel = null; MAIL.msg = null;
  if (r.sent === false) { toast(r.error, 'bad'); MAIL.folder = 'drafts'; } else toast('Email sent');
  await mailReload();
};
ACT['mail.draft'] = async () => {
  const p = { ...mailPayload(), save_only: true };
  try { await API.post('/mail/send', p); } catch (e) { toast(e.message, 'bad'); return; }
  closeAllOverlays(); toast('Saved in Drafts'); MAIL.folder = 'drafts'; MAIL.sel = null; MAIL.msg = null; await mailReload();
};
ACT['mail.new'] = () => mailCompose({});
ACT['mail.reply'] = () => { const m = MAIL.msg; if (!m) return; mailCompose({ title: 'Reply', box: m.mailbox.id, replyTo: m.id, to: mailAddr({ name: m.from_name, email: m.from_addr }), subject: /^re:/i.test(m.subject) ? m.subject : 'Re: ' + m.subject, body: mailQuote(m) }); };
ACT['mail.replyall'] = () => {
  const m = MAIL.msg; if (!m) return; const mine = m.mailbox.address;
  const cc = [...(m.to_addrs || []), ...(m.cc_addrs || [])].filter(a => a.email !== mine && a.email !== m.from_addr).map(mailAddr).join(', ');
  mailCompose({ title: 'Reply to all', box: m.mailbox.id, replyTo: m.id, to: mailAddr({ name: m.from_name, email: m.from_addr }), cc, subject: /^re:/i.test(m.subject) ? m.subject : 'Re: ' + m.subject, body: mailQuote(m) });
};
ACT['mail.forward'] = () => { const m = MAIL.msg; if (!m) return; mailCompose({ title: 'Forward', box: m.mailbox.id, subject: /^fwd?:/i.test(m.subject) ? m.subject : 'Fwd: ' + m.subject, body: `\n\n---------- Forwarded message ----------\nFrom: ${m.from_name ? m.from_name + ' ' : ''}<${m.from_addr}>\nDate: ${new Date(m.message_date).toLocaleString('en-GB')}\nSubject: ${m.subject}\n\n${m.body_text || ''}` }); };
ACT['mail.editdraft'] = () => {
  const m = MAIL.msg; if (!m) return;
  mailCompose({ title: 'Draft', box: m.mailbox.id, draftId: m.id, replyTo: null, to: (m.to_addrs || []).map(mailAddr).join(', '), cc: (m.cc_addrs || []).map(mailAddr).join(', '), bcc: (m.bcc_addrs || []).map(mailAddr).join(', '), subject: m.subject, body: m.body_text,
    files: (m.attachments || []).filter(a => a.file_id).map(a => ({ file_id: a.file_id, name: a.name, size: a.size })) });
};

/* ---------- templates ---------- */
function mailTemplatesView() {
  const rows = DB.q('mailTemplates');
  return table({ id: 'mail-tpl', title: 'Email Templates', rows: () => rows, ph: 'Search templates', sort: { k: 'name', dir: 1 }, onRow: mailManage() ? t => mailTplForm(t.id) : undefined, empty: 'No templates yet.',
    filters: [{ k: 'category', l: 'Category', o: uniq(rows.map(t => t.category).filter(Boolean)).sort(), get: t => t.category }],
    cols: [{ k: 'name', l: 'Template', r: t => `<div class="cellmain"><b>${esc(t.name)}</b><span>${esc(t.subject || '(no subject)')}</span></div>`, x: t => t.name },
      { k: 'category', l: 'Category', r: t => t.category ? `<span class="tag">${esc(t.category)}</span>` : '—', x: t => t.category },
      { k: 'variables', l: 'Fill-ins', r: t => (t.variables || []).map(v => `<span class="tag">{{${esc(v)}}}</span>`).join(' ') || '—', x: t => (t.variables || []).join(' ') },
      { k: 'active', l: 'Status', r: t => t.active ? spill('In use', 'ok') : spill('Switched off', 'mute'), x: t => t.active ? 'In use' : 'Switched off' }] })
    + `<p class="muted" style="margin-top:10px">Write <b>{{name}}</b> where the person's name goes. <b>{{sender_name}}</b>, <b>{{company}}</b> and <b>{{date}}</b> are filled in for you when you pick the template in a new email.</p>`;
}
function mailTplForm(id) {
  const t = id ? DB.get('mailTemplates', id) : null;
  openForm({ title: t ? 'Edit Template' : 'New Template', wide: true, vals: t ? { name: t.name, category: t.category, subject: t.subject, body: t.body, active: t.active } : { active: true }, submit: 'Save',
    fields: [{ n: 'name', l: 'Template name', req: true, half: true }, { n: 'category', l: 'Category', half: true, ph: 'Clients, Finance, Sales…' }, { n: 'subject', l: 'Subject' }, { n: 'body', l: 'Message', t: 'textarea', hint: 'Use {{name}}, {{sender_name}}, {{company}} and {{date}} where they should be filled in.' }, { n: 'active', l: 'In use (staff can pick it)', t: 'check' }],
    onSubmit: v => { apiAct(() => t ? API.patch('/mail/templates/' + t.id, { name: v.name, category: v.category || '', subject: v.subject || '', body: v.body || '', active: !!v.active }) : API.post('/mail/templates', { name: v.name, category: v.category || '', subject: v.subject || '', body: v.body || '', active: !!v.active }), { reload: ['mailTemplates'], ok: 'Template saved' }); },
    extra: t ? `<button class="btn danger" type="button" data-act="mail.tpl.del" data-id="${t.id}">${icon('trash', 'sm')} Delete</button>` : '' });
}
ACT['mail.tpl.new'] = () => mailTplForm(null);
ACT['mail.tpl.del'] = el => { const t = DB.get('mailTemplates', el.dataset.id); if (!t) return; confirmDlg(`Delete the template <b>${esc(t.name)}</b>?`, () => { closeAllOverlays(); apiAct(() => API.del('/mail/templates/' + t.id), { reload: ['mailTemplates'], ok: 'Template deleted' }); }, { yes: 'Delete', danger: true }); };

/* ---------- set-up: the mail server and the mailboxes ---------- */
/* Servers of the common mail providers, filled in when one is chosen. Zoho depends on the address you sign in at (mail.zoho.com, .eu, .in ...). */
const MAIL_PRESETS = [['', 'Choose your mail provider (optional)'], ['zoho', 'Zoho Mail, business (mail.zoho.com)'], ['zoho_eu', 'Zoho Mail, business (mail.zoho.eu)'], ['zoho_in', 'Zoho Mail, business (mail.zoho.in)'], ['zoho_au', 'Zoho Mail, business (mail.zoho.com.au)'], ['zoho_jp', 'Zoho Mail, business (mail.zoho.jp)'], ['zoho_free', 'Zoho Mail, free plan (mail.zoho.com)'], ['google', 'Gmail or Google Workspace'], ['m365', 'Microsoft 365 or Outlook']];
const mailPreset = (smtp, imap) => ({ sh: smtp, sp: 465, ss: true, ih: imap, ip: 993, is: true });
const MAIL_FILL = {
  zoho: mailPreset('smtppro.zoho.com', 'imappro.zoho.com'), zoho_eu: mailPreset('smtppro.zoho.eu', 'imappro.zoho.eu'), zoho_in: mailPreset('smtppro.zoho.in', 'imappro.zoho.in'), zoho_au: mailPreset('smtppro.zoho.com.au', 'imappro.zoho.com.au'), zoho_jp: mailPreset('smtppro.zoho.jp', 'imappro.zoho.jp'),
  zoho_free: mailPreset('smtp.zoho.com', 'imap.zoho.com'), google: mailPreset('smtp.gmail.com', 'imap.gmail.com'), m365: { sh: 'smtp.office365.com', sp: 587, ss: false, ih: 'outlook.office365.com', ip: 993, is: true },
};
const MAIL_ZOHO_HINT = 'Zoho: in the Zoho Mail settings, switch on IMAP access for each address. If an address uses two-step verification, create an app password in your Zoho account (Security, App Passwords) and use that as the mailbox password.';
function mailSetupView() {
  const sv = mailSrv();
  const smtp = sv && sv.smtp || {}, imap = sv && sv.imap || {};
  const ready = smtp.host && imap.host;
  const server = card('Company mail server', `${ready ? '' : `<div class="alert info" style="margin-bottom:12px">${icon('help', 'sm')}<span>Enter the mail server once. It is the same one your website hosting gives you for triconna.com (often <b>mail.triconna.com</b>). Then add each email address below.</span></div>`}`
    + kv([['Outgoing (SMTP)', smtp.host ? esc(smtp.host) + ':' + smtp.port + (smtp.secure ? ' (secure)' : '') : '<span class="muted">Not set</span>'], ['Incoming (IMAP)', imap.host ? esc(imap.host) + ':' + imap.port + (imap.secure ? ' (secure)' : '') : '<span class="muted">Not set</span>']])
    + `<div class="row" style="margin-top:12px"><button class="btn" data-act="mail.server">${icon('edit', 'sm')} Edit mail server</button></div>`, { ic: 'settings' });
  const rows = DB.q('mailboxesAll');
  const list = table({ id: 'mail-boxes', title: 'Mailboxes', rows: () => rows, ph: 'Search mailboxes', sort: { k: 'address', dir: 1 }, onRow: b => mailBoxForm(b.id), empty: 'No mailboxes yet. Add the first email address.',
    cols: [{ k: 'address', l: 'Email address', r: b => `<div class="cellmain"><b>${esc(b.address)}</b><span>${esc(b.display_name || '')}</span></div>`, x: b => b.address },
      { k: 'members', l: 'Who can use it', r: b => (b.members || []).length ? (b.members.slice(0, 3).map(m => `<span class="tag">${esc(m.name)}${m.can_send ? '' : ' (read only)'}</span>`).join(' ') + (b.members.length > 3 ? ` <span class="tag">+${b.members.length - 3}</span>` : '')) : '<span class="muted">Nobody yet</span>', x: b => (b.members || []).map(m => m.name).join(', ') },
      { k: 'state', l: 'Status', r: b => !b.has_password ? spill('No password', 'warn') : b.sync_error ? spill('Problem', 'bad') : b.last_sync_at ? spill('Connected', 'ok') : spill('Waiting', 'mute'), x: b => b.sync_error || (b.has_password ? 'Connected' : 'No password') },
      { k: 'messages', l: 'Messages', r: b => b.messages || 0, x: b => b.messages || 0 }] });
  return `<div class="grid2">${server}</div>` + list + `<p class="muted" style="margin-top:10px">People added to a mailbox can read and send from it. Being an administrator does not let you read someone else's mailbox: add yourself to a mailbox to open it. Every email sent from here is recorded in the audit trail.</p>`;
}
ACT['mail.server'] = () => {
  const sv = mailSrv(); const smtp = sv.smtp || {}, imap = sv.imap || {};
  openForm({ title: 'Company mail server', wide: true, submit: 'Save', vals: { sh: smtp.host || '', sp: smtp.port || 465, ss: smtp.host ? !!smtp.secure : true, ih: imap.host || '', ip: imap.port || 993, is: imap.host ? imap.secure !== false : true },
    fields: [{ n: 'x1', t: 'html', html: `<div class="alert info">${icon('help', 'sm')}<span>Use the names your hosting gives for the triconna.com mail. Choose your provider below and the names fill in (Zoho, Google, Microsoft), or type the names your host gave you (for hosting mail, usually <b>mail.triconna.com</b>, outgoing port 465 and incoming port 993, both with secure on). Each email address has its own password, added under Mailboxes.</span></div>` },
      { n: 'preset', l: 'Mail provider', t: 'select', o: MAIL_PRESETS.slice(1), blank: MAIL_PRESETS[0][1], fill: MAIL_FILL, hint: MAIL_ZOHO_HINT },
      { n: 'sep1', t: 'sep', l: 'Outgoing (SMTP)' }, { n: 'sh', l: 'Server name', req: true, ph: 'mail.triconna.com', hint: 'Only the name, without http://', half: true }, { n: 'sp', l: 'Port', t: 'number', req: true, half: true }, { n: 'ss', l: 'Secure connection (SSL)', t: 'check' },
      { n: 'sep2', t: 'sep', l: 'Incoming (IMAP)' }, { n: 'ih', l: 'Server name', req: true, ph: 'mail.triconna.com', half: true }, { n: 'ip', l: 'Port', t: 'number', req: true, half: true }, { n: 'is', l: 'Secure connection (SSL)', t: 'check' }],
    onSubmit: v => { apiAct(() => API.put('/mail/server', { smtp: { host: v.sh.trim(), port: +v.sp, secure: !!v.ss }, imap: { host: v.ih.trim(), port: +v.ip, secure: !!v.is } }), { reload: ['mailServer'], ok: 'Mail server saved' }); } });
};
function mailBoxForm(id) {
  const b = id ? DB.get('mailboxesAll', id) : null;
  const people = coUsers().sort(by(u => u.name)).map(u => [u.id, u.name + (u.dept ? ' · ' + u.dept : '')]);
  const own = b && b.server || {}; const os = own.smtp || {}, oi = own.imap || {};
  const vals = b ? { address: b.address, display_name: b.display_name, login: b.login, password: '', signature: b.signature, send: (b.members || []).filter(m => m.can_send).map(m => m.user_id), read: (b.members || []).filter(m => !m.can_send).map(m => m.user_id), own: !!(os.host || oi.host), sh: os.host || '', sp: os.port || 465, ss: !!os.secure, ih: oi.host || '', ip: oi.port || 993, is: oi.secure !== false, active: b.active }
    : { send: [], read: [], sp: 465, ss: true, ip: 993, is: true, active: true };
  openForm({ title: b ? 'Edit Mailbox' : 'Add Mailbox', wide: true, vals, submit: 'Save',
    fields: [{ n: 'address', l: 'Email address', req: true, ph: 'sales@triconna.com' }, { n: 'display_name', l: 'Name shown to people who get your emails', ph: 'Triconna Sales', half: true }, { n: 'login', l: 'Sign-in name (if different)', half: true, hint: 'Leave empty when it is the full email address.' },
      { n: 'password', l: b && b.has_password ? 'New password (leave empty to keep the saved one)' : 'Mailbox password', t: 'password', hint: 'The password of this email address on your mail host. It is stored encrypted and never shown again.' },
      { n: 'signature', l: 'Signature added to every email', t: 'textarea' },
      { n: 'send', l: 'People who can read and send', t: 'multi', o: people }, { n: 'read', l: 'People who can only read', t: 'multi', o: people },
      { n: 'own', l: 'This mailbox uses a different mail server', t: 'check', reform: true },
      { n: 'preset', l: 'Mail provider', t: 'select', o: MAIL_PRESETS.slice(1), blank: MAIL_PRESETS[0][1], fill: MAIL_FILL, show: v => v.own },
      { n: 'sh', l: 'Outgoing server', show: v => v.own, half: true }, { n: 'sp', l: 'Port', t: 'number', show: v => v.own, half: true }, { n: 'ss', l: 'Secure connection (SSL)', t: 'check', show: v => v.own },
      { n: 'ih', l: 'Incoming server', show: v => v.own, half: true }, { n: 'ip', l: 'Port', t: 'number', show: v => v.own, half: true }, { n: 'is', l: 'Secure connection (SSL)', t: 'check', show: v => v.own },
      ...(b ? [{ n: 'active', l: 'In use', t: 'check' }] : [])],
    extra: b ? `<button class="btn" type="button" data-act="mail.box.test" data-id="${b.id}">${icon('check', 'sm')} Test connection</button><button class="btn danger" type="button" data-act="mail.box.del" data-id="${b.id}">${icon('trash', 'sm')} Delete</button>` : '',
    onSubmit: v => {
      const sendIds = v.send || []; const members = [...sendIds.map(u => ({ user_id: u, can_send: true })), ...(v.read || []).filter(u => !sendIds.includes(u)).map(u => ({ user_id: u, can_send: false }))];
      const server = v.own ? { smtp: v.sh ? { host: v.sh.trim(), port: +v.sp || 465, secure: !!v.ss } : undefined, imap: v.ih ? { host: v.ih.trim(), port: +v.ip || 993, secure: !!v.is } : undefined } : null;
      const body = { address: v.address.trim(), display_name: v.display_name || '', login: v.login || '', signature: v.signature || '', members, server, ...(v.password ? { password: v.password } : {}), ...(b ? { active: !!v.active } : {}) };
      apiAct(async () => { const r = b ? await API.patch('/mail/mailboxes/' + b.id, body) : await API.post('/mail/mailboxes', body); return r; }, { reload: ['mailboxesAll', 'mailboxes'], ok: b ? 'Mailbox saved' : 'Mailbox added. Use "Test connection" to check the password.' });
    } });
}
ACT['mail.box.new'] = () => mailBoxForm(null);
ACT['mail.box.test'] = async el => {
  toast('Testing…');
  try {
    const r = await API.post('/mail/mailboxes/' + el.dataset.id + '/test', {});
    const line = (l, x) => `<div class="mtest ${x.ok ? 'ok' : 'bad'}">${icon(x.ok ? 'check' : 'x', 'sm')}<span><b>${l}</b> ${x.ok ? 'works.' : esc(x.error || 'did not work.')}</span></div>`;
    openModal({ title: 'Connection test', body: line('Sending (outgoing server)', r.smtp) + line('Reading (incoming server)', r.imap), foot: '<button class="btn primary" data-act="ov.close">Close</button>' });
  } catch (e) { toast(e.message, 'bad'); }
  DB.invalidate('mailboxesAll'); refresh();
};
ACT['mail.box.del'] = el => { const b = DB.get('mailboxesAll', el.dataset.id); if (!b) return; confirmDlg(`Delete the mailbox <b>${esc(b.address)}</b>? Its ${b.messages || 0} saved messages are removed from Tri-OP (the mail host keeps its own copy). This cannot be undone.`, () => { closeAllOverlays(); apiAct(() => API.del('/mail/mailboxes/' + b.id), { reload: ['mailboxesAll', 'mailboxes'], ok: 'Mailbox deleted' }); }, { yes: 'Delete', danger: true }); };
