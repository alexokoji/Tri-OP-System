'use strict';
/* ----- leads ----- */
const leadRow = l => ({ ...l, estName: estateOf(l.estateId)?.name || l.interest || '', officerName: userName(l.officer) });
function crmBoard() {
  const stages = LEAD_STAGES(); const ls = DB.q('leads');
  return `<div class="row" style="margin-bottom:12px"><label class="chip">${icon('user', 'sm')}<select data-on="crm.officer" aria-label="Officer">${opts(salesOfficers().map(u => [u.id, u.name]), UI.crmOfficer || '', 'All officers')}</select></label><span class="sp"></span><span class="small muted">Drag cards between stages. Losing a lead needs a reason.</span></div><div class="board">${stages.map(st => { const items = ls.filter(l => l.stage === st && (!UI.crmOfficer || l.officer === UI.crmOfficer)).sort(by(l => l.lastTouch || 0, -1)); return `<div class="col" data-stage="${esc(st)}"><div class="chd"><b style="font-weight:500">${esc(st)}</b><span class="n">${items.length}</span></div>${items.map(l => `<div class="kc" draggable="${crmW()}" data-lead="${l.id}" data-act="lead.open" data-id="${l.id}"><b>${esc(l.name)}</b><span class="small muted">${esc(estateOf(l.estateId)?.name || l.interest || 'No estate yet')} · ${l.budget ? moneyShort(l.budget) : '—'}</span><div class="meta">${avatar(userName(l.officer), 'sm')}<span>${esc(l.source)}</span>${l.nextFollow && l.nextFollow <= today() && !['Won', 'Lost'].includes(st) ? '<span class="pill warn nodot">Follow up</span>' : ''}</div></div>`).join('') || '<div class="small muted" style="padding:8px">No leads</div>'}</div>`; }).join('')}</div>`;
}
ACT['crm.officer'] = el => { UI.crmOfficer = el.value; render(); };
document.addEventListener('dragstart', e => { const c = e.target.closest?.('.kc[data-lead]'); if (c) { e.dataTransfer.setData('text/plain', c.dataset.lead); e.dataTransfer.effectAllowed = 'move'; } });
document.addEventListener('dragover', e => { const c = e.target.closest?.('.col[data-stage]'); if (c) { e.preventDefault(); c.classList.add('over'); } });
document.addEventListener('dragleave', e => { e.target.closest?.('.col[data-stage]')?.classList.remove('over'); });
document.addEventListener('drop', e => { const c = e.target.closest?.('.col[data-stage]'); if (!c) return; e.preventDefault(); c.classList.remove('over'); const id = e.dataTransfer.getData('text/plain'); if (id) moveLead(id, c.dataset.stage); });
function moveLead(id, stage) {
  const l = DB.get('leads', id); if (!l || l.stage === stage) return; if (!crmW()) return toast('You can view the pipeline but not change it.', 'warn');
  const to = body => apiAct(() => API.post('/leads/' + id + '/stage', body), { reload: ['leads'], ok: 'Moved to ' + stage });
  if (stage === 'Lost') return askText('Why was this lead lost?', 'Reason', n => { to({ stage: stageKey(stage), reason: n }); }, { submit: 'Mark lost' });
  const s = DB.q('sales').find(x => x.leadId === id && !['revoked', 'expired'].includes(x.status));
  if (stage === 'Won' && !s) return saleForm({ leadId: id, stage });
  if (stage === 'Reserved' && !s && !DB.q('reservations').some(r => r.leadId === id && r.status === 'active')) return saleForm({ leadId: id, stage });
  to({ stage: stageKey(stage) });
}
