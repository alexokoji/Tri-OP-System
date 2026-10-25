'use strict';
/* ----- lookups (PLT-05): the lists the forms offer, stored per company ----- */
const LK_IC = { leadStages: 'target', leadSources: 'share', paymentMethods: 'coins', expenseCategories: 'receipt', cities: 'pin', banks: 'building' };
function admLookups() {
  const canEdit = perm('admin', 'manage_settings'); const ls = DB.q('lookups'); const vals = ls.reduce((n, l) => n + l.values.length, 0), custom = ls.filter(l => l.custom).length;
  const kpis = admKpis(
    tile({ cls: 'lime', ic: 'list', title: 'Lookup lists', value: ls.length, unit: 'lists', sub: 'They fill the drop-downs on the forms' }),
    tile({ ic: 'tag', title: 'Values in all lists', value: vals, unit: 'values', sub: `${custom} ${custom === 1 ? 'list has' : 'lists have'} been customised` }),
    admDark({ ic: 'refresh', title: 'Changes apply to new entries straight away', sub: 'Records already saved keep the value they have.' }));
  return kpis + `<div class="adm-find"><label class="chip">${icon('search', 'sm')}<input type="search" placeholder="Search lists and values" data-adm-q="#adm-lk" aria-label="Search lookup lists"></label></div><div class="grid g2 adm-lk" id="adm-lk" style="align-items:start">${ls.map(l => `<div data-s="${esc((l.label + ' ' + l.values.join(' ')).toLowerCase())}">${card(esc(l.label), `<div class="adm-vals">${l.values.map((v, i) => `<span class="vchip"><em>${i + 1}</em>${esc(v)}</span>`).join('') || '<span class="muted small">No values yet</span>'}</div>${l.hint ? `<p class="small muted" style="margin-top:12px">${esc(l.hint)}</p>` : ''}`, { ic: LK_IC[l.key] || 'list', acts: canEdit ? `<button class="btn sm" data-act="lk.edit" data-k="${esc(l.key)}">${icon('edit', 'sm')} Edit list</button>` : '' })}</div>`).join('')}</div>`;
}
ACT['lk.edit'] = el => {
  const l = DB.get('lookups', el.dataset.k); if (!l) return;
  openForm({ title: 'Edit list · ' + esc(l.label), fields: [{ n: 'v', l: 'One value per line', t: 'textarea', req: true, hint: l.hint }], vals: { v: l.values.join('\n') }, submit: 'Save list',
    onSubmit: v => { const values = v.v.split('\n').map(x => x.trim()).filter(Boolean); apiAct(() => API.put('/lookups/' + encodeURIComponent(l.key), { values }), { reload: ['lookups', ...(l.key === 'leadStages' ? ['leads'] : [])], ok: 'List saved', }).then(() => { if (l.key === 'leadStages' && typeof loadStages === 'function') { CRM_STAGES = []; loadStages().then(() => render()); } }); } });
};
