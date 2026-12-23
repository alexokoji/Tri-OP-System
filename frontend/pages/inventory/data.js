'use strict';
/* inventory: loaders for this module's data (COLL), what each route needs (NEEDS) and API-backed actions. */

const PLOT_STATUS_IN = { fully_paid: 'paid' };            // API status -> screen status
const PLOT_STATUS_OUT = { paid: 'fully_paid' };           // screen status -> API status
const TITLE_IN = { pending: 'Pending', in_progress: 'In progress', issued: 'Issued' };
const TITLE_OUT = { 'Pending': 'pending', 'In progress': 'in_progress', 'Issued': 'issued' };
const TITLE_KEYS = ['survey', 'deed', 'cofo'];

/* INV-06: the survey plan image needs the sign-in token, so it is fetched once per file and shown from a local address. */
const LAYOUT_URLS = {}; const LAYOUT_BUSY = {};
function layoutUrl(fileId) {
  if (!fileId) return '';
  if (LAYOUT_URLS[fileId]) return LAYOUT_URLS[fileId];
  if (!LAYOUT_BUSY[fileId]) {
    LAYOUT_BUSY[fileId] = true;
    apiRequest('GET', '/files/' + fileId + '/download', { raw: true }).then(r => r.blob()).then(b => { LAYOUT_URLS[fileId] = URL.createObjectURL(b); render(); }).catch(e => { console.warn(e); LAYOUT_BUSY[fileId] = false; });
  }
  return '';
}

COLL.estates = async () => { const rows = await API.list('/estates'); await DB.ensure(['plots']); const plots = DB.q('plots'); return rows.map(e => estateDetails({
  id: e.id, code: e.code, name: e.name, location: e.location || '', status: e.status === 'active' ? 'Selling' : capWords(e.status), tripayRef: e.tripay_estate_ref || '',
  titleType: '', sizes: [], blocks: [], created: ms(e.created_at),
  plans: (e.plans || []).map(p => ({ id: p.plan_ref, name: p.name, months: p.months, depositPct: Number(p.deposit_pct), uplift: Number(p.uplift_pct) })),
  prices: (e.prices || []).map(p => ({ sqm: Number(p.size_sqm), price: naira(p.price_kobo) })), syncMode: e.sync_mode || 'request',
  plansSynced: ms(e.plans_synced_at), pricesSynced: ms(e.prices_synced_at), layoutFile: e.layout_file_id || '', layoutName: e.layout_name || '',
  desc: e.description || '', promo: e.promo || '', inspSchedule: e.inspection_schedule || '', titleSet: e.title_type || '', deposit: e.initial_deposit_kobo != null ? naira(e.initial_deposit_kobo) : '', depositPct: e.initial_deposit_pct != null ? Number(e.initial_deposit_pct) : null, visible: e.website_visible !== false, gallery: e.gallery || [],
  counts: { total: e.plots, available: e.available, reserved: e.reserved, allocated: e.allocated, sold: e.sold_paid },
}, plots)); };
/* Estate details the screens show (title types, sizes and prices, blocks) come from its plots; the price list comes from Tri-Pay once it has been synced. */
function estateDetails(e, plots) {
  const ps = plots.filter(p => p.estate === e.id);
  e.blocks = uniq(ps.map(p => p.block).filter(Boolean)).sort();
  e.titleType = e.titleSet || uniq(ps.map(p => p.titleType).filter(Boolean)).join(', ');
  e.sizes = e.prices && e.prices.length ? e.prices.slice() : uniq(ps.map(p => p.sqm)).sort((a, b) => a - b).map(sqm => ({ sqm, price: Math.max(...ps.filter(p => p.sqm === sqm).map(p => p.price)) }));
  Object.defineProperty(e, 'layout', { get: () => layoutUrl(e.layoutFile), enumerable: true, configurable: true });
  return e;
}
COLL.plots = async () => {
  const rows = await API.all('/plots');
  return rows.map(p => {
    const block = String(p.block || '').replace(/^block\s+/i, ''); const no = block && String(p.plot_number).startsWith(block) && String(p.plot_number).length > block.length ? String(p.plot_number).slice(block.length) : String(p.plot_number);
    return {
      id: p.id, estate: p.estate_id, estateName: p.estate_name, block, blockId: p.block_id || '', no, number: p.plot_number, sqm: Number(p.size_sqm), sizeClass: p.size_class || 'standard', price: naira(p.price_kobo),
      status: PLOT_STATUS_IN[p.status] || p.status, survey: p.survey_number || '', titleType: p.title_type || '', type: p.property_type,
      saleId: p.sale_id || '', saleNo: p.sale_no || '', clientId: p.client_id || '', clientName: p.client_name || '', log: null, docs: null, created: ms(p.created_at),
      pos: p.map_x != null && p.map_y != null ? { x: Number(p.map_x), y: Number(p.map_y) } : null,
    };
  });
};
COLL.reservations = async () => (await API.list('/reservations')).map(r => ({ id: r.id, plotId: r.plot_id, leadId: r.lead_id, clientId: r.client_id, expires: day(r.expires_at), status: r.status, deposit: r.deposit_confirmed }));

/* INV-09 site inspections: dates and times stay as booked (YYYY-MM-DD and HH:MM). */
const INSP_STATUS_IN = { scheduled: 'Scheduled', completed: 'Completed', cancelled: 'Cancelled' };
const INSP_RESULT = { interested: 'Interested', undecided: 'Undecided', not_interested: 'Not interested' };
COLL.inspections = async () => (!perm('inspections', 'view') ? [] : await API.list('/inspections')).map(i => ({
  id: i.id, leadId: i.lead_id || '', clientId: i.client_id || '', clientName: i.who_name || '', phone: i.who_phone || '', estateId: i.estate_id, plotId: i.plot_id || '', plotNumber: i.plot_number || '',
  date: day(i.scheduled_date), time: i.scheduled_time || '', officer: i.officer_id || '', status: INSP_STATUS_IN[i.status] || capWords(i.status), outcome: i.outcome || i.cancel_reason || '',
  result: INSP_RESULT[i.result] || '', notes: i.notes || '', created: ms(i.created_at), code: i.inspection_code || '', mode: i.mode || 'physical', source: i.source || 'staff', codeSent: ms(i.code_sent_at),
}));

/* INV-08 title documents: one row per fully paid or documented plot, with its three documents. */
const titleDocIn = d => ({ s: TITLE_IN[d.status] || 'Pending', date: day(d.issued_date), exp: day(d.expected_date), ref: d.reference || '', label: d.label });
const titleDocs = docs => Object.fromEntries(TITLE_KEYS.map(k => [k, titleDocIn(docs[k] || { status: 'pending' })]));
COLL.titles = async () => (await API.list('/title-documents')).map(t => ({
  id: t.id, estate: t.estate_id, estateName: t.estate_name, block: String(t.block || '').replace(/^block\s+/i, ''), number: t.plot_number, status: PLOT_STATUS_IN[t.plot_status] || t.plot_status,
  clientName: t.client_name || '', clientId: t.client_id || '', saleNo: t.sale_no || '', docs: titleDocs(t.docs), cofoLabel: t.docs.cofo.label,
}));

NEEDS.inventory = (parts) => {
  const tab = parts[0] || 'estates'; const base = ['estates', 'plots', 'reservations'].concat(perm('crm', 'view') ? ['sales'] : []);
  if (tab === 'titles') return base.concat(['titles']);
  if (tab === 'inspections') return base.concat(['inspections', 'leads', 'clients']);
  return base;
};

/* Plot detail (status history, sale, reservation, title documents), fetched when a plot is opened. */
async function loadPlotDetail(id) {
  const [d, t] = await Promise.all([API.get('/plots/' + id), perm('inventory', 'view') ? API.maybe('/plots/' + id + '/titles') : null]);
  const p = DB.get('plots', id); if (!p) return null;
  const st = s => PLOT_STATUS_IN[s] || s;
  p.log = d.history.map(h => ({ ts: ms(h.at), from: st(h.from_status) || 'available', to: st(h.to_status), by: h.actor_id || 'system', byName: h.actor_name, note: h.reason || '' }));
  p.sale = d.sale ? { id: d.sale.id, no: d.sale.sale_no, status: d.sale.status, total: naira(d.sale.price_kobo), paid: naira(d.sale.paid_kobo), clientName: d.sale.client_name } : null;
  p.reservation = d.reservation ? { id: d.reservation.id, expires: day(d.reservation.expires_at) } : null;
  p.reservedUntil = p.reservation ? p.reservation.expires : '';
  p.allowed = (d.allowed_transitions || []).map(st);
  p.docs = t && t.tracked ? titleDocs(t.docs) : null;
  p.docLabels = t && t.tracked ? Object.fromEntries(TITLE_KEYS.map(k => [k, t.docs[k].label])) : null;
  return p;
}

/* Plot status changes go through the API, which enforces the allowed lifecycle. */
function setPlotStatus(plot, to, note = '') {
  return API.post('/plots/' + plot.id + '/status', { status: PLOT_STATUS_OUT[to] || to, reason: note || 'Changed in Tri-OP' });
}
