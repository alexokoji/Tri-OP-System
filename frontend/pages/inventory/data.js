'use strict';
/* inventory: loaders for this module's data (COLL), what each route needs (NEEDS) and API-backed actions. */

const PLOT_STATUS_IN = { fully_paid: 'paid' };            // API status -> screen status
const PLOT_STATUS_OUT = { paid: 'fully_paid' };           // screen status -> API status

COLL.estates = async () => { const rows = await API.list('/estates'); await DB.ensure(['plots']); const plots = DB.q('plots'); return rows.map(e => estateDetails({
  id: e.id, code: e.code, name: e.name, location: e.location || '', status: e.status === 'active' ? 'Selling' : capWords(e.status), tripayRef: e.tripay_estate_ref || '',
  titleType: '', sizes: [], plans: [], blocks: [], layout: '', created: ms(e.created_at),
  counts: { total: e.plots, available: e.available, reserved: e.reserved, allocated: e.allocated, sold: e.sold_paid },
}, plots)); };
/* Estate details the screens show (title types, sizes and prices, blocks) come from its plots. */
function estateDetails(e, plots) {
  const ps = plots.filter(p => p.estate === e.id);
  e.blocks = uniq(ps.map(p => p.block).filter(Boolean)).sort();
  e.titleType = uniq(ps.map(p => p.titleType).filter(Boolean)).join(', ');
  e.sizes = uniq(ps.map(p => p.sqm)).sort((a, b) => a - b).map(sqm => ({ sqm, price: Math.max(...ps.filter(p => p.sqm === sqm).map(p => p.price)) }));
  return e;
}
COLL.plots = async () => {
  const rows = await API.all('/plots');
  return rows.map(p => {
    const block = String(p.block || '').replace(/^block\s+/i, ''); const no = block && String(p.plot_number).startsWith(block) && String(p.plot_number).length > block.length ? String(p.plot_number).slice(block.length) : String(p.plot_number);
    return {
      id: p.id, estate: p.estate_id, estateName: p.estate_name, block, blockId: p.block_id || '', no, number: p.plot_number, sqm: Number(p.size_sqm), price: naira(p.price_kobo),
      status: PLOT_STATUS_IN[p.status] || p.status, survey: p.survey_number || '', titleType: p.title_type || '', type: p.property_type,
      saleId: p.sale_id || '', saleNo: p.sale_no || '', clientId: p.client_id || '', clientName: p.client_name || '', log: null, docs: null, created: ms(p.created_at),
    };
  });
};
COLL.reservations = async () => (await API.list('/reservations')).map(r => ({ id: r.id, plotId: r.plot_id, leadId: r.lead_id, clientId: r.client_id, expires: day(r.expires_at), status: r.status, deposit: r.deposit_confirmed }));
COLL.inspections = async () => [];

NEEDS.inventory = () => ['estates', 'plots', 'reservations'];

/* Plot detail (status history, sale, reservation), fetched when a plot is opened. */
async function loadPlotDetail(id) {
  const d = await API.get('/plots/' + id);
  const p = DB.get('plots', id); if (!p) return null;
  const st = s => PLOT_STATUS_IN[s] || s;
  p.log = d.history.map(h => ({ ts: ms(h.at), from: st(h.from_status) || 'available', to: st(h.to_status), by: h.actor_id || 'system', byName: h.actor_name, note: h.reason || '' }));
  p.sale = d.sale ? { id: d.sale.id, no: d.sale.sale_no, status: d.sale.status, total: naira(d.sale.price_kobo), paid: naira(d.sale.paid_kobo), clientName: d.sale.client_name } : null;
  p.reservation = d.reservation ? { id: d.reservation.id, expires: day(d.reservation.expires_at) } : null;
  p.reservedUntil = p.reservation ? p.reservation.expires : '';
  p.allowed = (d.allowed_transitions || []).map(st);
  return p;
}

/* Plot status changes go through the API, which enforces the allowed lifecycle. */
function setPlotStatus(plot, to, note = '') {
  return API.post('/plots/' + plot.id + '/status', { status: PLOT_STATUS_OUT[to] || to, reason: note || 'Changed in Tri-OP' });
}
