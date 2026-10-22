'use strict';
/* ----- lookups (PLT-05): the lists the forms offer, stored per company ----- */
function admLookups() {
  const canEdit = perm('admin', 'manage_settings');
  return `<div class="alert info" style="margin-bottom:14px">${icon('list', 'sm')}<span>These lists fill the drop-downs on the forms. A change applies to new entries straight away; records already saved keep the value they have.</span></div><div class="grid g2">${DB.q('lookups').map(l => card(esc(l.label), `<div class="row wrap" style="margin-bottom:10px">${l.values.map(v => `<span class="tag">${esc(v)}</span>`).join('')}</div>${l.hint ? `<p class="small muted" style="margin-bottom:10px">${esc(l.hint)}</p>` : ''}${canEdit ? `<button class="btn sm" data-act="lk.edit" data-k="${esc(l.key)}">Edit list</button>` : ''}`, { ic: 'list' })).join('')}</div>`;
}
ACT['lk.edit'] = el => {
  const l = DB.get('lookups', el.dataset.k); if (!l) return;
  openForm({ title: 'Edit list · ' + esc(l.label), fields: [{ n: 'v', l: 'One value per line', t: 'textarea', req: true, hint: l.hint }], vals: { v: l.values.join('\n') }, submit: 'Save list',
    onSubmit: v => { const values = v.v.split('\n').map(x => x.trim()).filter(Boolean); apiAct(() => API.put('/lookups/' + encodeURIComponent(l.key), { values }), { reload: ['lookups', ...(l.key === 'leadStages' ? ['leads'] : [])], ok: 'List saved', }).then(() => { if (l.key === 'leadStages' && typeof loadStages === 'function') { CRM_STAGES = []; loadStages().then(() => render()); } }); } });
};
