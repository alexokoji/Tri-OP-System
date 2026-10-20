'use strict';
/* ----- lookups ----- */
function admLookups() {
  const defs = [['leadStages', 'Lead pipeline stages (keep Won and Lost last)', LEAD_STAGES()], ['leadSources', 'Lead sources', LEAD_SOURCES()]];
  return `<div class="grid g2">${defs.map(([k, l, vals]) => card(esc(l), `<div class="row wrap" style="margin-bottom:10px">${vals.map(v => `<span class="tag">${esc(v)}</span>`).join('')}</div>${can('admin.config') ? `<button class="btn sm" data-act="lk.edit" data-k="${k}">Edit list</button>` : ''}`, { ic: 'list' })).join('')}</div>`;
}
ACT['lk.edit'] = el => { const k = el.dataset.k; const cur = k === 'leadStages' ? LEAD_STAGES() : LEAD_SOURCES(); openForm({ title: 'Edit list', fields: [{ n: 'v', l: 'One value per line', t: 'textarea', req: true, hint: k === 'leadStages' ? 'Won and Lost must remain, last. Losing a lead always needs a reason.' : '' }], vals: { v: cur.join('\n') }, onSubmit: v => { let vals = v.v.split('\n').map(x => x.trim()).filter(Boolean); if (k === 'leadStages') { vals = vals.filter(x => !['Won', 'Lost'].includes(x)).concat(['Won', 'Lost']); } const ex = DB.q('lookups').find(l => l.key === k); if (ex) DB.set('lookups', ex.id, { values: vals }); else DB.add('lookups', { key: k, values: vals }); render(); } }); };
