'use strict';
function rltLeads() {
  const rows = () => DB.q('leads').filter(l => l.realtorId).map(l => ({ ...l, realtor: rltOf(l.realtorId)?.name || '', prot: l.protectedUntil && l.protectedUntil >= today() }));
  const all = rows(); const won = all.filter(l => l.stage === 'Won').length;
  const tiles = sgTiles([
    { ic: 'share', title: 'Realtor leads', delta: monthDelta(all, l => l.created), value: all.length, sub: 'Submitted through Tri-Pay or Form A' },
    { cls: 'lime', ic: 'shield', title: 'Protected now', value: all.filter(l => l.prot).length, sub: 'Inside the ' + DB.setting('protectionDays') + '-day window' },
    { ic: 'trophy', title: 'Won', value: won, sub: pct(won, all.length) + '% of realtor leads' },
    { cls: 'dark', ic: 'users', title: 'Realtors submitting', value: uniq(all.map(l => l.realtor).filter(Boolean)).length, sub: 'With at least one lead' }
  ]);
  return tiles + sgBanner('shield', `Leads submitted by realtors arrive in the CRM attributed to them. A protection window of <b>${DB.setting('protectionDays')} days</b> blocks conflicting claims by other realtors.`) + tableV(leadViews(all), { id: 'rleads', title: 'Realtor leads', rows, onRow: l => go('crm/leads?l=' + l.id), empty: 'No leads from realtors yet.', cols: [{ k: 'name', l: 'Lead', r: l => `<div class="cellmain"><b>${esc(l.name)}</b><span>${esc(l.phone)}</span></div>`, x: l => l.name }, { k: 'realtor', l: 'Submitted by' }, { k: 'stage', l: 'Stage', r: l => spill(l.stage) }, { k: 'protectedUntil', l: 'Protection', r: l => l.prot ? spill('Until ' + fmtDate(l.protectedUntil), 'info') : '<span class="muted">Expired</span>', x: l => l.protectedUntil || '' }] });
}
