'use strict';
/* ---------- inventory ---------- */
const PLOT_FLOW = { available: ['reserved', 'withheld'], reserved: ['available', 'allocated', 'withheld'], allocated: ['paid', 'revoked', 'withheld'], paid: ['documented', 'revoked'], documented: ['revoked'], withheld: ['available'], revoked: ['available'] };
const PLOT_STATUSES = ['available', 'reserved', 'allocated', 'paid', 'documented', 'withheld', 'revoked'];
const PLOT_LABEL = { available: 'Available', reserved: 'Reserved', allocated: 'Allocated', paid: 'Fully paid', documented: 'Documented', withheld: 'Withheld', revoked: 'Revoked' };
function setPlotStatus(plot, to, note = '', patch = {}) {
  if (plot.status !== to && !(PLOT_FLOW[plot.status] || []).includes(to)) throw new Error(`A ${PLOT_LABEL[plot.status].toLowerCase()} plot cannot move to ${PLOT_LABEL[to].toLowerCase()}.`);
  const log = (plot.log || []).concat([{ ts: Date.now(), from: plot.status, to, by: SESS.uid || 'system', note }]);
  DB.set('plots', plot.id, { status: to, log, ...patch }, { action: 'plot-status' });
}
const estateOf = id => DB.get('estates', id);
const plotLabel = p => { const e = p && estateOf(p.estate); return p ? `${e ? e.name : '—'} · ${p.block ? p.block + ' ' : ''}Plot ${p.no}` : '—'; };
function plotPrice(p) { return p.price; }
function activeSaleOfPlot(plotId) { return DB.q('sales').find(s => s.plotIds.includes(plotId) && ['active', 'pending', 'completed'].includes(s.status)); }
