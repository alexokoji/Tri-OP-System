'use strict';
/* Slack history import (CHAT-10): upload Slack's export (.zip), see its channels and people, choose channels, import. */
let SLK = null;
ACT['slack.open'] = () => {
  SLK = { ref: '', preview: null };
  openModal({ title: 'Import message history from Slack', wide: true, live: false, body: `<p class="muted" style="margin-bottom:12px">In Slack, an owner uses <b>Export data</b> to get a .zip of the workspace’s history. Upload it here, choose the channels to bring in, and each becomes a channel in Tri-OP with its messages, threads and times. People are matched to staff by email or name; anyone else keeps their Slack name. Importing the same export again adds nothing twice. Direct messages are never imported.</p><div class="fld"><label>Slack export (.zip)</label><input type="file" id="slk-file" accept=".zip,application/zip" data-on="slack.file"></div><div id="slk-body"></div>`, foot: `<button class="btn" data-act="ov.close">Close</button><button class="btn primary" id="slk-go" data-act="slack.go" disabled>Import chosen channels</button>` });
};
ACT['slack.file'] = async el => {
  const f = el.files && el.files[0]; if (!f) return; const box = $('#slk-body'); box.innerHTML = '<p class="muted">Reading the export…</p>';
  try { const up = await API.upload(f, { purpose: 'slack_export' }); SLK.ref = up.ref; SLK.preview = await API.post('/chat/admin/slack/preview', { file: up.ref }); slackShow(); }
  catch (e) { box.innerHTML = `<div class="alert bad">${icon('warn', 'sm')}<span>${esc(e.message)}</span></div>`; }
};
function slackShow() {
  const p = SLK.preview; const box = $('#slk-body'); if (!box) return;
  box.innerHTML = `<div class="alert info" style="margin:10px 0">${icon('users', 'sm')}<span>${p.people.matched} of ${p.people.total} people in the export match Tri-OP staff.${p.people.unmatched.length ? ' Not matched (they keep their Slack name): ' + p.people.unmatched.slice(0, 12).map(u => esc(u.name)).join(', ') + (p.people.unmatched.length > 12 ? ' and ' + (p.people.unmatched.length - 12) + ' more' : '') + '.' : ''}</span></div>
  <table class="tbl"><thead><tr><th></th><th>Slack channel</th><th>Messages</th><th>Period</th><th>Name in Tri-OP</th></tr></thead><tbody>${p.channels.map((c, i) => `<tr><td><input type="checkbox" data-act="slack.pick" data-i="${i}" ${c.conflict ? '' : ''}></td><td><b style="font-weight:500">${esc(c.name)}</b>${c.private ? ' ' + spill('Private', 'mute') : ''}${c.archived ? ' ' + spill('Archived', 'mute') : ''}<div class="small muted">${esc(c.topic || '')}</div></td><td class="num">${c.messages}</td><td class="small">${c.first ? fmtDate(isoDate(new Date(c.first).getTime())) + ' to ' + fmtDate(isoDate(new Date(c.last).getTime())) : '—'}</td><td><input data-slk-name="${i}" value="${esc(c.target_name)}" style="width:170px;border:1px solid #CBD1CB;border-radius:10px;padding:6px 8px">${c.conflict ? `<div class="small" style="color:var(--bad-ink)">${esc(c.conflict)}</div>` : c.will_add_to_existing ? '<div class="small muted">Adds to the channel already imported</div>' : ''}</td></tr>`).join('')}</tbody></table><div id="slk-result"></div>`;
  slackReady();
}
const slackPicked = () => $$('[data-act="slack.pick"]:checked').map(x => +x.dataset.i);
function slackReady() { const g = $('#slk-go'); if (g) g.disabled = !slackPicked().length; }
ACT['slack.pick'] = () => slackReady();
ACT['slack.go'] = async () => {
  const picks = slackPicked(); if (!picks.length) return;
  const channels = picks.map(i => ({ id: SLK.preview.channels[i].id, as: ($(`[data-slk-name="${i}"]`)?.value || '').trim() || undefined }));
  const g = $('#slk-go'); if (g) g.disabled = true;
  try {
    const r = await API.post('/chat/admin/slack/import', { file: SLK.ref, channels });
    const n = r.channels.reduce((s, c) => s + c.messages + c.replies, 0);
    $('#slk-result').innerHTML = `<div class="alert ok" style="margin-top:10px">${icon('check', 'sm')}<span>${n} messages imported into ${r.channels.length} channel${r.channels.length === 1 ? '' : 's'}: ${r.channels.map(c => '#' + esc(c.channel) + ' (' + c.messages + ' messages, ' + c.replies + ' replies' + (c.skipped ? ', ' + c.skipped + ' already there' : '') + ')').join('; ')}.${r.retention_warning ? ' ' + esc(r.retention_warning) : ''}</span></div>`;
    SLK.ref = ''; DB.invalidate(['channels', 'messages']); toast(n + ' messages imported'); await refresh();
  } catch (e) { toast(e.message, 'bad'); slackReady(); }
};
