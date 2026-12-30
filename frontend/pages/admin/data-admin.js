'use strict';
/* ----- data administration (PLT-06) ----- */
const num0 = v => { const n = parseFloat(String(v ?? '').replace(/[^\d.-]/g, '')); return isNaN(n) ? 0 : n; };
const PLAN_MONTHS = s => { const x = String(s || '').toLowerCase(); if (/outright|full/.test(x)) return 0; const m = x.match(/(\d+)/); return m ? +m[1] : 0; };

/* Saves a file the server sends (export, template, snapshot) through the browser. */
async function fetchDownload(path, fallbackName) {
  try {
    const r = await API.get(path, null, { raw: true }); const blob = await r.blob();
    const cd = r.headers.get('content-disposition') || ''; const m = /filename="([^"]+)"/.exec(cd);
    const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = m ? m[1] : fallbackName; document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 800);
    return r;
  } catch (e) { toast(e.message || 'The download failed', 'bad'); return null; }
}
const IMPORTERS = [
  ['clients', 'Import clients'], ['leads', 'Import leads'], ['estates', 'Import estates'], ['plots', 'Import plots'],
];
const MIGRATIONS = [['migration.plots', '1 · Land allocation database'], ['migration.sales', '2 · Client payment tracker'], ['migration.realtors', '3 · TARP community sheet']];

function admData() {
  const checks = DB.q('integrity'); const bad = checks.filter(c => c.count).length; const w = perm('data', 'bin') || can('admin.config');
  const runs = DB.q('importRuns'); const dupes = DB.q('dupes').length;
  const okN = checks.length - bad;
  const kpis = admKpis(
    tile({ cls: 'lime', ic: 'shield', title: 'Integrity checks', value: okN, unit: '/ ' + checks.length + ' passed', caps: { v: okN, max: checks.length || 1 }, sub: bad ? `${bad} need attention` : 'All checks passed' }),
    tile({ ic: 'upload', title: 'Imports so far', delta: monthDelta(runs, r => r.at), value: runs.length, unit: runs.length === 1 ? 'run' : 'runs', sub: `${runs.filter(r => r.status === 'imported').length} imported · ${dupes} duplicate ${dupes === 1 ? 'client' : 'clients'} to merge` }),
    admDark({ ic: 'layers', title: `${DB.q('bin').length} ${DB.q('bin').length === 1 ? 'record' : 'records'} in the recycle bin`, sub: 'Take a company snapshot before any big import or clean-up.', btn: `<button class="btn" data-act="adm.backup">${icon('download', 'sm')} Download company snapshot</button>` }));
  const health = card('Data integrity checks', checks.length ? checks.map(c => lrow({ ic: c.count ? 'warn' : 'check', tone: c.count ? 'dark' : '', title: esc(c.label), sub: c.count ? esc(c.items.slice(0, 5).map(i => i.label).join(', ')) + (c.count > 5 ? '…' : '') : 'No problems found', right: c.count ? spill(c.count + ' to fix', 'warn') : spill('Passed', 'ok') })).join('') : emptyState('No checks are available to your role.', 'shield'), { ic: 'shield', acts: `<button class="btn sm" data-act="chk.run">${icon('refresh', 'sm')} Run again</button>` });
  const mig = card('Migration from the spreadsheets', `<p class="muted adm-desc">Sales records move from the spreadsheets, are reconciled, then the sheets are retired (Section 8.3). Cleaning rules applied on import: multiple plots in one cell (<code>20 &amp; 25</code>) become one plot each; amounts and dates become numbers and dates; the <code>p:</code> phone prefix is stripped; test rows and duplicates are removed; each plan gets one opening payment for the amount paid to date and Tri-Pay makes the remaining schedule. Every file is checked first (dry run) and nothing is saved until you confirm.</p>${MIGRATIONS.map(([k, l]) => lrow({ ic: 'layers', title: l, sub: 'Checked first as a dry run', right: icon('chevr', 'sm'), act: 'imp.open', data: `data-k="${k}"` })).join('')}${lrow({ ic: 'scale', tone: 'sage', title: 'Reconciliation report', sub: 'Compare the sheets with what was imported', right: icon('chevr', 'sm'), act: 'mig.recon' })}`, { ic: 'layers' });
  const tools = `<div class="adm-qls">${IMPORTERS.map(([k, l]) => admQl({ ic: 'upload', title: l, sub: 'Check, then import', act: 'imp.open', data: `data-k="${k}"` })).join('')}${admQl({ ic: 'upload', title: 'Import from Zoho Projects', sub: 'Open projects and tasks', act: 'adm.zoho' })}${admQl({ ic: 'chat', title: 'Import Slack history', sub: 'Channels and messages', act: 'slack.import' })}${admQl({ ic: 'download', title: 'Export a table', sub: 'CSV, Excel or JSON', act: 'adm.export' })}${admQl({ ic: 'copy', title: 'Merge duplicate clients', sub: dupes ? `${dupes} to review` : 'No duplicates found', act: 'adm.merge' })}${admQl({ ic: 'refresh', title: 'Restore a backup', sub: 'How it is done', act: 'adm.restore' })}</div>`;
  return kpis + `<div class="grid g2" style="align-items:start">${health}<div class="stack">${mig}${card('Import and export', tools, { ic: 'upload' })}</div></div>
  <div class="adm-gap">${card('Imports', table({ id: 'imports', title: 'Imports', rows: () => runs, export: false, ps: 6, empty: 'No imports yet.', cols: [{ k: 'at', l: 'When', r: r => fmtDT(r.at), sv: r => r.at }, { k: 'kind', l: 'What', r: r => `<span class="tag">${esc(importLabel(r.kind))}</span>` , x: r => importLabel(r.kind) }, { k: 'file', l: 'File' }, { k: 'mode', l: 'Run', r: r => r.mode === 'commit' ? 'Import' : 'Check only', x: r => r.mode }, { k: 'total', l: 'Rows', num: true }, { k: 'bad', l: 'Problems', num: true }, { k: 'created', l: 'Added', num: true }, { k: 'updated', l: 'Updated', num: true }, { k: 'status', l: 'Result', r: r => spill(r.status === 'imported' ? 'Imported' : r.status === 'checked' ? 'Checked' : 'Refused', r.status === 'refused' ? 'bad' : r.status === 'imported' ? 'ok' : 'mute') }, { k: 'by', l: 'By' }] }), { ic: 'upload' })}</div>
  ${admIsRoot() ? `<div class="adm-gap">${card('Erase all data', `<p class="muted adm-desc">Starts the company over. Every lead, client, sale, estate, payment, ledger entry, HR record, document, message, task and every other person's account is removed. You stay signed in as the main administrator, and the set-up stays: settings, integrations, roles, pipeline, chart of accounts and rules. It cannot be undone, so take a backup first.</p><button class="btn danger" data-act="adm.erase">${icon('trash', 'sm')} Erase all data…</button>`, { ic: 'warn' })}</div>` : ''}
  <div class="adm-gap">${card('Recycle bin', table({ id: 'bin', title: 'Recycle bin', rows: () => DB.q('bin'), export: false, empty: 'The recycle bin is empty.', ps: 8, cols: [{ k: 'c', l: 'Type', r: b => `<span class="tag">${esc(b.c)}</span>` }, { k: 'name', l: 'Record' }, { k: 'at', l: 'Deleted', r: b => fmtDT(b.at), sv: b => b.at }, { k: 'by', l: 'By', r: b => esc(b.byName || userName(b.by)), x: b => b.byName || userName(b.by) }, { k: 'a', l: '', r: b => w ? `<button class="btn sm" data-act="bin.restore" data-id="${esc(b.id)}" data-e="${esc(b.entity)}">Restore</button><button class="btn sm danger" data-act="bin.purge" data-id="${esc(b.id)}" data-e="${esc(b.entity)}">Delete forever</button>` : '' , x: () => '' }] }), { ic: 'trash' })}</div>`;
}
const importLabel = k => ({ clients: 'Clients', leads: 'Leads', estates: 'Estates', plots: 'Plots', 'migration.plots': 'Land allocation database', 'migration.sales': 'Client payment tracker', 'migration.realtors': 'TARP community sheet' }[k] || k);

ACT['chk.run'] = async () => { DB.invalidate(['integrity']); await refresh(); toast('Checks run again'); };
ACT['bin.restore'] = el => apiAct(() => API.post(`/data/bin/${el.dataset.e}/${el.dataset.id}/restore`, {}), { reload: ['bin', 'integrity', 'dupes', 'clients', 'leads', 'tasks'], ok: 'Restored' });
ACT['bin.purge'] = el => confirmDlg('Delete this record for good? It cannot be brought back.', () => apiAct(() => API.del(`/data/bin/${el.dataset.e}/${el.dataset.id}`), { reload: ['bin'], ok: 'Deleted for good' }), { yes: 'Delete forever', danger: true });

/* ---- export ---- */
ACT['adm.export'] = async () => {
  const kinds = await API.list('/data/export'); if (!kinds.length) return toast('Your role cannot export data.', 'warn');
  openForm({ title: 'Export a table', fields: [{ n: 'c', l: 'Data set', t: 'select', req: true, blank: false, o: kinds.map(k => [k.key, k.label]) }, { n: 'f', l: 'Format', t: 'select', blank: false, o: [['csv', 'CSV'], ['xlsx', 'Excel'], ['json', 'JSON']] }, ...(perm('workspace', 'upload') ? [{ n: 'dest', l: 'Send it to', t: 'select', blank: false, o: [['download', 'This computer'], ['workspace', 'Workspace (Zoho WorkDrive)']] }] : [])], vals: { f: 'csv', dest: 'download' }, submit: 'Export',
    onSubmit: v => { if (v.dest === 'workspace') { closeAllOverlays(); sendToWorkspace(() => serverFile(`/data/export/${v.c}`, { format: v.f }, `${v.c}.${v.f}`), v.c); return false; } fetchDownload(`/data/export/${v.c}?format=${v.f}`, `${v.c}.${v.f}`); } });
};
ACT['adm.backup'] = () => {
  if (!perm('data', 'backup')) return toast('Only the Super Admin can download a snapshot.', 'warn');
  confirmDlg('Download a copy of every record of this company as one file? It contains client and staff details, so store it safely. Passwords and two-factor secrets are not included.', async () => { const r = await fetchDownload('/data/snapshot', 'tri-op-snapshot.json'); if (r) toast('Snapshot downloaded. Checksum ' + (r.headers.get('x-snapshot-sha256') || '').slice(0, 12) + '…'); }, { yes: 'Download snapshot', title: 'Company snapshot' });
};
ACT['adm.restore'] = () => openModal({ title: 'Restoring a backup', live: false, body: '<p>Restoring replaces live records, so it is done by your IT host, not from this screen. Day-to-day safety comes from the database backups the host takes; the snapshot you download here is an extra copy for safekeeping or for moving a company.</p><p style="margin-top:8px">The steps (database restore, restoring from a snapshot, the checks to run afterwards and the backup schedule) are written down in <code>docs/data-backup-restore.md</code> in the project. Give it to whoever looks after the server.</p>', foot: '<button class="btn primary" data-act="ov.close">Close</button>' });
ACT['slack.import'] = () => ACT['slack.open']();   // the Slack import itself lives in pages/chat/slack-import.js

/* ---- import: choose a file, check it, then import ---- */
const IMP = { kind: null, file: null, rep: null };
async function impPost(kind, file, commit, skip) {
  const f = new FormData(); f.append('file', file);
  return apiRequest('POST', `/data/import/${kind}?dry_run=${commit ? 'false' : 'true'}${skip ? '&skip_errors=true' : ''}`, { form: f });
}
ACT['imp.open'] = async el => {
  const kind = el.dataset.k; IMP.kind = kind; IMP.file = null; IMP.rep = null;
  let info = (await API.list('/data/import/kinds')).find(k => k.kind === kind); if (!info) return toast('Your role cannot import this.', 'warn');
  openModal({ title: esc(info.label), xl: true, live: false, body: `<p class="muted" style="margin-bottom:10px">${esc(info.about)}</p><p class="small" style="margin-bottom:10px">Columns: <code>${info.columns.join(', ')}</code> · Template: <a href="#" data-act="imp.tpl" data-f="csv">CSV</a> · <a href="#" data-act="imp.tpl" data-f="xlsx">Excel</a>${info.migration ? '. For Excel, use one tab per estate or per sheet as in the original.' : ''}</p><div class="fld"><label for="impfile">File (CSV or Excel)</label><input type="file" id="impfile" accept=".csv,.xlsx,text/csv"></div><div id="impres" style="margin-top:12px"></div>`,
    foot: '<button class="btn" data-act="ov.close">Close</button><button class="btn primary" id="impgo" data-act="imp.go" disabled>Import</button>' });
  const e = OV.stack[OV.stack.length - 1];
  $('#impfile', e.root).addEventListener('change', async ev => {
    const file = ev.target.files[0]; IMP.file = file || null; IMP.rep = null; $('#impgo', e.root).disabled = true; if (!file) return;
    $('#impres', e.root).innerHTML = '<p class="muted">Checking the file…</p>';
    try { IMP.rep = await impPost(kind, file, false, false); paintImp(e.root, IMP.rep, false); } catch (err) { $('#impres', e.root).innerHTML = `<div class="alert bad">${icon('warn', 'sm')}<span>${esc(err.message)}</span></div>`; }
  });
};
ACT['imp.tpl'] = el => fetchDownload(`/data/import/${IMP.kind}/template?format=${el.dataset.f}`, `${IMP.kind}-template.${el.dataset.f}`);
function paintImp(root, r, done) {
  const errs = r.rows.filter(x => x.status === 'error'), warns = r.rows.filter(x => x.status === 'warning'); const S = r.summary || {};
  const extra = [];
  if (S.estates_to_create && S.estates_to_create.length) extra.push('New estates: ' + S.estates_to_create.join(', '));
  if (S.skipped_sheets && S.skipped_sheets.length) extra.push('Tabs not migrated: ' + S.skipped_sheets.join(', '));
  if (S.contract_value_kobo != null) extra.push(`Contract value ${money(naira(S.contract_value_kobo))} · paid ${money(naira(S.paid_kobo))} · balance ${money(naira(S.balance_kobo))} · ${S.matched_to_allocation_database} plots matched to the allocation database`);
  if (S.realtors != null) extra.push(`${S.realtors} realtors · ${S.test_rows_removed} test rows removed · ${S.duplicates_removed} duplicates between tabs removed`);
  const head = done ? (r.status === 'imported' ? `<div class="alert ok">${icon('check', 'sm')}<span><b>Imported.</b> ${r.created} added, ${r.updated} updated, ${r.skipped} skipped.</span></div>` : `<div class="alert bad">${icon('warn', 'sm')}<span><b>Nothing was imported</b> because the file has problems. Fix them, or import the valid rows only.</span></div>`)
    : `<div class="alert ${errs.length ? '' : 'ok'}">${errs.length ? icon('warn', 'sm') : icon('check', 'sm')}<span><b>${r.ok_rows}</b> of ${r.total_rows} rows are ready, <b>${errs.length}</b> have problems${warns.length ? `, ${warns.length} to look at` : ''}. Nothing has been saved yet.</span></div>`;
  const list = (title, rows, cls) => rows.length ? `<div class="small" style="margin-top:10px"><b>${title}</b></div><div class="small" style="max-height:170px;overflow:auto">${rows.slice(0, 60).map(x => `<div class="${cls}">${x.sheet && x.sheet !== 'Sheet1' ? esc(x.sheet) + ' · ' : ''}Row ${x.row}${x.label ? ' · ' + esc(x.label) : ''}: ${esc(x.message || '')}</div>`).join('')}${rows.length > 60 ? `<div class="muted">…and ${rows.length - 60} more</div>` : ''}</div>` : '';
  $('#impres', root).innerHTML = head + (extra.length ? `<div class="small" style="margin-top:8px">${extra.map(esc).join('<br>')}</div>` : '') + list('Problems', errs, '') + list('To look at', warns, 'muted');
  const go = $('#impgo', root);
  if (done) { go.disabled = true; go.textContent = 'Done'; }
  else { go.disabled = !r.ok_rows; go.textContent = errs.length ? `Import the ${r.ok_rows} valid rows` : 'Import'; }
}
ACT['imp.go'] = async () => {
  const e = OV.stack[OV.stack.length - 1]; if (!IMP.file || !IMP.rep) return;
  const skip = IMP.rep.error_rows > 0; const go = $('#impgo', e.root); go.disabled = true; go.textContent = 'Importing…';
  try {
    const r = await impPost(IMP.kind, IMP.file, true, skip); IMP.rep = r; paintImp(e.root, r, true);
    DB.invalidate(['importRuns', 'integrity', 'estates', 'plots', 'clients', 'leads', 'sales', 'payments', 'realtors', 'bin']); await refresh();
    if (r.status === 'imported') toast(`${r.created} added, ${r.updated} updated`);
  } catch (err) { go.disabled = false; go.textContent = 'Import'; toast(err.message, 'bad'); }
};

/* ---- merge duplicate clients by phone ---- */
ACT['adm.merge'] = async () => {
  if (!perm('data', 'merge')) return toast('Your role cannot merge records.', 'warn');
  DB.invalidate(['dupes']); await DB.ensure(['dupes']);
  const groups = DB.q('dupes');
  openModal({ title: 'Merge duplicate clients', xl: true, live: false, foot: '<button class="btn primary" data-act="ov.close">Close</button>',
    body: groups.length ? `<p class="muted" style="margin-bottom:10px">Clients with the same phone number. Choose the record to keep: its sales, interactions and tickets stay, and the others\' are moved onto it. The merged record goes to the recycle bin and the merge is recorded in the audit log.</p>${groups.map(g => `<div class="card white" style="margin-bottom:10px"><div class="small muted">Phone ending ${esc(g.phone.slice(-7))}</div>${g.clients.map(c => `<div class="row" style="padding:6px 0;border-top:1px solid #E8EBE8"><div class="grow"><b style="font-weight:500">${esc(c.name)}</b> <span class="small muted">${esc(c.phone || '')}${c.email ? ' · ' + esc(c.email) : ''}</span><div class="small muted">${c.sales} sales · ${c.interactions} interactions · ${c.tickets} tickets · added ${fmtDate(day(c.created_at))}</div></div><button class="btn sm" data-act="merge.keep" data-g="${esc(g.phone)}" data-id="${c.id}">Keep this one</button></div>`).join('')}</div>`).join('')}` : `<div class="alert ok">${icon('check', 'sm')}<span>No duplicate clients found.</span></div>` });
};
ACT['merge.keep'] = el => {
  const g = DB.q('dupes').find(x => x.phone === el.dataset.g); if (!g) return; const keep = g.clients.find(c => c.id === el.dataset.id); const others = g.clients.filter(c => c.id !== keep.id);
  confirmDlg(`Keep <b>${esc(keep.name)}</b> and merge ${others.map(o => esc(o.name)).join(', ')} into it? This moves their sales, interactions and tickets.`, async () => {
    const r = await apiAct(() => API.post('/data/merge/clients', { keep_id: keep.id, merge_ids: others.map(o => o.id), reason: 'Duplicate by phone number' }), { reload: ['dupes', 'bin', 'clients', 'sales', 'integrity'], ok: 'Clients merged', render: false });
    if (r) { closeAllOverlays(); await refresh(); }
  }, { yes: 'Merge', title: 'Merge clients' });
};

/* ---- reconciliation (Section 8.3: plot counts by estate and status, contract value, paid and balance) ---- */
ACT['mig.recon'] = async () => {
  let r; try { r = await API.get('/data/migration/reconciliation'); } catch (e) { return toast(e.message, 'bad'); }
  const T = r.totals;
  openModal({ title: 'Reconciliation report', xl: true, live: false, body: `<div class="grid g3" style="margin-bottom:14px">${tile({ ic: 'estate', title: 'Sold plots', value: T.sold_plots, sub: `of ${T.plots} plots` })}${tile({ cls: 'tea', ic: 'receipt', title: 'Contract value', value: moneyShort(naira(T.contract_value_kobo)), sub: 'Paid ' + moneyShort(naira(T.paid_kobo)) })}${tile({ cls: 'dark', ic: 'scale', title: 'Total balance', value: moneyShort(naira(T.balance_kobo)) })}</div>
    <table class="tbl"><thead><tr><th>Estate</th><th class="num">Plots</th><th class="num">Available</th><th class="num">Reserved</th><th class="num">Sold</th><th class="num">Contract value</th><th class="num">Paid</th><th class="num">Balance</th></tr></thead><tbody>${r.estates.map(x => `<tr><td>${esc(x.name)}</td><td class="num">${x.plots}</td><td class="num">${x.available}</td><td class="num">${x.reserved}</td><td class="num">${x.sold}</td><td class="num">${money(naira(x.contract_value_kobo))}</td><td class="num">${money(naira(x.paid_kobo))}</td><td class="num">${money(naira(x.balance_kobo))}</td></tr>`).join('')}</tbody></table>
    <h4 style="margin:16px 0 6px;font-weight:500">Differences between the two sheets</h4>${r.issues.map(i => `<div style="padding:5px 0;border-bottom:1px solid #E8EBE8"><div class="row">${i.items.length ? icon('warn', 'sm') : icon('check', 'sm')}<span class="grow">${esc(i.label)}</span><b style="font-weight:500">${i.items.length}</b></div>${i.items.length ? `<div class="small muted" style="padding-left:24px">${esc(i.items.slice(0, 8).join('; '))}${i.items.length > 8 ? '…' : ''}</div>` : ''}</div>`).join('')}`,
    foot: '<button class="btn" data-act="ov.close">Close</button><button class="btn primary" data-act="recon.print">Print or save PDF</button>' });
};
ACT['recon.print'] = () => printHtml('<div class="doc"><div class="lh"><b>Migration reconciliation</b><span>' + esc(company().name) + ' · ' + fmtDate(today()) + '</span></div>' + $('.modal .mb').innerHTML + '</div>');

/* Erase all data (main administrator only): shows what goes and what stays, then asks for the phrase and the password. */
ACT['adm.erase'] = async () => {
  let pv; try { pv = await API.get('/admin/erase/preview'); } catch (e) { return toast(e.message || 'Could not read what would be erased', 'bad'); }
  const top = pv.top.map(t => `<li>${t.count.toLocaleString('en-NG')} ${esc(t.label)}</li>`).join('');
  openForm({ title: 'Erase all data', wide: true, submit: 'Erase everything', fields: [
    { t: 'html', n: 'w', html: `<div class="alert bad" style="margin-bottom:10px"><span><b>This cannot be undone.</b> About ${pv.records.toLocaleString('en-NG')} records, ${pv.users} other user account${pv.users === 1 ? '' : 's'} and ${pv.files} uploaded file${pv.files === 1 ? '' : 's'} will be deleted for good, including the audit trail.</span></div>
      ${top ? `<div class="small muted">Mostly:</div><ul class="small" style="columns:2;margin:4px 0 10px 18px">${top}</ul>` : ''}
      <div class="small"><b>What stays:</b><ul style="margin:4px 0 10px 18px">${pv.stays.map(x => `<li>${esc(x)}</li>`).join('')}</ul></div>` },
    { n: 'password', l: 'Your password', t: 'password', req: true },
    { n: 'confirm', l: `Type ${pv.phrase} to confirm`, req: true, ph: pv.phrase, vf: v => (v || '').trim() === pv.phrase ? '' : 'Type the words exactly as shown' }],
  onSubmit: v => apiAct(() => API.post('/admin/erase', { password: v.password, confirm: v.confirm }), { render: false }).then(r => {
    if (!r) return false; closeAllOverlays(); toast('All data erased. Reloading…'); setTimeout(() => location.reload(), 1500); return false;
  }) });
};
