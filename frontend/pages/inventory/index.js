'use strict';
/* Property inventory and allocation (M-INV) */

const INV_TABS = [{ k: 'estates', l: 'Estates' }, { k: 'plots', l: 'All Plots' }, { k: 'titles', l: 'Title Documents' }];
const docLabel = (e, k) => k === 'survey' ? 'Survey plan' : k === 'deed' ? 'Deed of assignment' : (e && e.titleType === "Governor's Consent" ? "Governor's Consent" : 'C of O');
const soldStatuses = ['allocated', 'paid', 'documented'];

PAGES.inventory = (parts, q) => {
  if (parts[0] === 'inspections') { setTimeout(() => go('crm/inspections'), 0); return ''; }   /* Site inspections now live in Sales and CRM */
  const tab = parts[0] || 'estates'; const w = modAccess('inventory') === 'write' && can('inv.write');
  if (tab === 'estate') return sgPage('estate', invEstate(parts[1]));
  const pc = Stat.plots(); const total = DB.q('plots').length;
  const acts = w ? (tab === 'plots' ? `<button class="btn primary" data-act="plot.new">${icon('plus', 'sm')} Add Plot</button><button class="btn" data-act="plot.many">${icon('layers', 'sm')} Add Many Plots</button><button class="btn" data-act="est.new">${icon('plus', 'sm')} Add Estate</button>` : `<button class="btn primary" data-act="est.new">${icon('plus', 'sm')} Add Estate</button>`) : '';
  let body = '';
  if (tab === 'estates') body = invEstates(); else if (tab === 'plots') body = invPlots(); else if (tab === 'titles') body = invTitles();
  openFromQuery('p', id => openPlot(id));
  return sgPage('inv pg-sales-inv-' + tab, pageHead({ title: `Property${pi('estate', true)}inventory`, sub: `${total} plots across ${DB.q('estates').length} estates · ${pc.available} available · ${pc.reserved} reserved`, acts }) + tabs('inventory', withForms(INV_TABS), tab) + insStrip('inventory', tab) + body);
};
