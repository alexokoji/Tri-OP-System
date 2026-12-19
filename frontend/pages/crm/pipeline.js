'use strict';
/* ----- leads ----- */
const leadRow = l => ({ ...l, estName: estateOf(l.estateId)?.name || l.interest || '', officerName: userName(l.officer) });
function crmBoard() {
  const stages = LEAD_STAGES(); const all = DB.q('leads'); const ls = all.filter(l => !UI.crmOfficer || l.officer === UI.crmOfficer);
  const t = today(); const live = ls.filter(l => !['Won', 'Lost'].includes(l.stage)); const due = live.filter(l => l.nextFollow && l.nextFollow <= t);
  const won = ls.filter(l => l.stage === 'Won').length, lost = ls.filter(l => l.stage === 'Lost').length;
  const tiles = sgTiles([
    { ic: 'users', title: 'Open leads', value: live.length, delta: deltaLine(wkN(live, 0, 7), wkN(live, 7, 14), { vs: 'vs the week before' }), sub: live.filter(l => Date.now() - (l.created || 0) < 7 * 864e5).length + ' added this week' },
    { cls: 'lime', ic: 'coins', title: 'Pipeline value', value: moneyShort(sum(live, l => l.budget)), sub: 'Stated budgets of open leads' },
    { cls: 'dark', ic: 'clock', title: 'Follow-ups due', value: due.length, sub: due.length ? 'Waiting for a call or a visit' : 'You are up to date' },
    { cls: 'tea', ic: 'trophy', title: 'Won', value: won, sub: lost + ' lost · ' + pct(won, won + lost) + '% of closed leads won' }
  ]);
  const col = st => {
    const items = ls.filter(l => l.stage === st).sort(by(l => l.lastTouch || 0, -1)); const val = sum(items, l => l.budget); const closed = ['Won', 'Lost'].includes(st);
    return `<div class="col ${st === 'Won' ? 'won' : st === 'Lost' ? 'lost' : ''}" data-stage="${esc(st)}"><div class="chd"><span class="ci">${icon(st === 'Won' ? 'trophy' : st === 'Lost' ? 'x' : st === 'Reserved' ? 'lock' : st === 'Inspection' ? 'inspect' : st === 'Negotiation' ? 'chat' : st === 'Contacted' ? 'phone' : 'plus')}</span><b>${esc(st)}</b><span class="n">${items.length}</span>${val && !closed ? `<span class="v">${moneyShort(val)}</span>` : ''}</div>${items.map(l => `<div class="kc" draggable="${crmW()}" data-lead="${l.id}" data-act="lead.open" data-id="${l.id}"><div class="kt">${avatar(l.name, 'sm')}<div class="km"><b>${esc(l.name)}</b><span>${esc(estateOf(l.estateId)?.name || l.interest || 'No estate yet')}</span></div><em>${l.budget ? moneyShort(l.budget) : '—'}</em></div><div class="meta"><span class="tag">${esc(l.source)}</span>${avatar(userName(l.officer), 'sm')}${l.nextFollow && l.nextFollow <= t && !['Won', 'Lost'].includes(st) ? `<span class="pill warn nodot">${icon('clock', 'sm')} Follow up</span>` : ''}</div></div>`).join('') || `<div class="sg-none">${icon(st === 'Won' ? 'trophy' : 'inbox')}<span>No leads</span></div>`}</div>`;
  };
  return tiles + sgBar(`<label class="chip">${icon('user', 'sm')}<select data-on="crm.officer" aria-label="Officer">${opts(salesOfficers().map(u => [u.id, u.name]), UI.crmOfficer || '', 'All officers')}</select></label>`, `<span class="sg-hint">${icon('arrowur', 'sm')} Drag cards between stages. Losing a lead needs a reason.</span>`) + `<div class="board">${stages.map(col).join('')}</div>`;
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
