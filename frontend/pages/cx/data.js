'use strict';
/* cx: loaders for this module's data (COLL), what each route needs (NEEDS) and API-backed actions. */

const TK_PRI_IN = { urgent: 'Urgent', high: 'High', normal: 'Medium', low: 'Low' };
const TK_PRI_OUT = { Urgent: 'urgent', High: 'high', Medium: 'normal', Low: 'low' };
const TK_ST_IN = { open: 'Open', in_progress: 'In progress', waiting_client: 'Waiting on client', resolved: 'Resolved', closed: 'Closed' };
const TK_ST_OUT = { 'Open': 'open', 'In progress': 'in_progress', 'Waiting on client': 'waiting_client', 'Resolved': 'resolved', 'Closed': 'closed' };
const TK_CH_IN = { email: 'Email', phone: 'Phone', whatsapp: 'WhatsApp', walk_in: 'Walk-in', tripay: 'Tri-Pay', web: 'Web', internal: 'Internal' };
const TK_CH_OUT = { Email: 'email', Phone: 'phone', WhatsApp: 'whatsapp', 'Walk-in': 'walk_in', Web: 'web', Internal: 'internal' };
const NPS_MS_IN = { allocated: 'Allocation', fully_paid: 'Full payment', documented: 'Documentation' };
const NPS_MS_OUT = { Allocation: 'allocated', 'Full payment': 'fully_paid', Documentation: 'documented' };
let CX_CATS = [];   // ticket categories from the server: [{ key, name }]
let CX_SLA = [];    // SLA policies from the server
const tkCats = () => CX_CATS.length ? CX_CATS.map(c => c.name) : TK_CATS;

function mapTicket(t) {
  const cat = t.category && typeof t.category === 'object' ? t.category : null;
  return {
    id: t.id, no: t.ticket_no, clientId: t.client_id || '', clientName: t.requester_name || '', saleId: t.sale_id || '', plotId: t.plot_id || '',
    subject: t.subject, description: t.description || '', category: cat ? cat.name : (t.category || 'Uncategorised'), categoryKey: cat ? cat.key : (t.category_key || ''),
    priority: TK_PRI_IN[t.priority] || capWords(t.priority), channel: TK_CH_IN[t.channel] || capWords(t.channel), owner: t.owner_id || '', status: TK_ST_IN[t.status] || capWords(t.status),
    kind: t.kind || 'enquiry', complaintType: t.complaint_type || '', resolution: t.resolution || '',
    created: ms(t.created_at), slaDue: ms(t.resolution_due_at), firstDue: ms(t.first_response_due_at), firstAt: ms(t.first_responded_at), firstBreached: !!t.breached_first_response, paused: !!t.paused_at,
    csat: t.csat_score ?? null, csatNote: t.csat_comment || '', resolvedAt: ms(t.resolved_at), breached: !!(t.breached_first_response || t.breached_resolution), escalated: (t.escalation_level || 0) > 0, notes: null,
  };
}

COLL.tickets = async () => {
  const [rows, cats, pols] = await Promise.all([API.all('/cx/tickets'), API.list('/cx/categories'), API.list('/cx/sla-policies')]);
  CX_CATS = cats.filter(c => c.active !== false).map(c => ({ key: c.key, name: c.name })); CX_SLA = pols;
  if (pols.length) DB.setSetting('slaHours', { ...DB.setting('slaHours'), ...Object.fromEntries(pols.map(p => [TK_PRI_IN[p.priority], Math.round(p.resolution_minutes / 6) / 10])) });
  const prev = new Map((DB.d.tickets || []).map(t => [t.id, t]));   // keep a drawer's detail until it is fetched again
  return rows.map(r => { const t = mapTicket(r); const p = prev.get(t.id); if (p && p.notes) Object.assign(t, { notes: p.notes, client: p.client, sale: p.sale, plot: p.plot }); return t; });
};

/* Survey answers (NPS) and milestone notices sent to clients. */
COLL.surveys = async () => {
  const [nps, notes] = await Promise.all([API.list('/cx/surveys'), API.list('/cx/notices')]);
  return nps.map(s => ({ id: s.id, kind: 'NPS', clientId: s.client_id, clientName: s.client, saleId: s.sale_id, milestone: NPS_MS_IN[s.milestone] || capWords(s.milestone), score: s.score, comment: s.comment || '', ts: ms(s.responded_at || s.sent_at), answered: !!s.responded_at }))
    .concat(notes.map(n => ({ id: n.id, kind: 'Notice', clientId: n.client_id, clientName: n.client, saleId: n.sale_id, milestone: NPS_MS_IN[n.milestone] || capWords(n.milestone), ts: ms(n.created_at),
      note: (NPS_MS_IN[n.milestone] || capWords(n.milestone)) + ' notice for ' + n.sale_no + (n.channels && n.channels.length ? ' sent by ' + n.channels.map(c => c === 'sms' ? 'SMS' : c).join(' and ') : '') })));
};

NEEDS.cx = (parts) => (parts[0] === 'client' && CXP_ID !== parts[1] ? DB.invalidate('cxprofile') : 0, ['tickets', 'clients', 'sales', 'plots', 'estates', 'users', 'cxsettings', ...({ surveys: ['surveys', 'cxfeedback', 'cxreviews', 'cxthemes', 'cxrevstats'], appointments: ['appointments', 'leads'], follow: ['cxfollow', 'cxchanges'], documentation: ['cxdocs', 'cxchanges'], reports: ['cxmonthly'], client: ['cxprofile', 'cxsettings'] }[parts[0]] || [])]);

/* Ticket detail (conversation, client, sale and plot), fetched when a ticket is opened. */
async function loadTicketDetail(id) {
  const d = await API.get('/cx/tickets/' + id);
  let t = DB.get('tickets', id); if (!t) { (DB.d.tickets = DB.d.tickets || []).push(mapTicket(d)); t = DB.get('tickets', id); }
  const pre = { inbound: 'Client: ', outbound: 'Reply: ', note: '', system: '' };
  Object.assign(t, mapTicket({ ...d, csat_score: d.csat ? d.csat.score : null, csat_comment: d.csat ? d.csat.comment : '' }));
  t.notes = d.messages.map(m => ({ by: '', byName: m.author_name || 'System', ts: ms(m.created_at), text: (pre[m.direction] || '') + m.body }));
  t.client = d.client; t.sale = d.sale ? { id: d.sale.id, no: d.sale.sale_no } : null; t.plot = d.plot;
  return t;
}
/* Runs a ticket action, then refreshes the list and the open drawer. */
function tkAct(id, fn, ok) { return apiAct(fn, { reload: ['tickets'], ok }).then(async r => { if (r !== undefined) { await loadTicketDetail(id).catch(() => null); refreshOverlays(); } return r; }); }

/* ---------- the relationship side: settings, follow-ups, scores with reasons, reviews, property changes, documentation ---------- */
const CXS_DEFAULT = { themes: [], complaint_types: [], checkin_months: 6, checkin_months_hni: 3, review_target_pct: 30, documentation_days: 14, documentation_admin_roles: ['super_admin'] };
COLL.cxsettings = async () => { const s = await API.get('/cx/settings'); return [{ id: 'cx', ...s }]; };
const cxs = () => DB.q('cxsettings')[0] || CXS_DEFAULT;
const cxThemeName = k => (cxs().themes.find(t => t.key === k) || {}).name || (k ? capWords(String(k).replace(/_/g, ' ')) : '');
const cxTypeName = k => (cxs().complaint_types.find(t => t.key === k) || {}).name || (k ? capWords(String(k).replace(/_/g, ' ')) : '');
COLL.cxfollow = async () => (await API.list('/cx/follow-ups')).map(f => ({ id: f.id, clientId: f.client_id, client: f.client, kind: f.follow_up_kind, summary: f.summary, promise: day(f.promise_date), at: ms(f.at), daysOpen: Number(f.days_open) || 0 }));
const mapChange = c => ({ id: c.id, clientId: c.client_id, client: c.client, saleNo: c.sale_no || '', plot: c.plot_number ? c.plot_number + (c.estate ? ', ' + c.estate : '') : '', source: c.source, what: c.what, at: ms(c.changed_at), by: c.changed_by_name || '', informed: ms(c.informed_at), channel: c.informed_channel || '', informedBy: c.informed_by_name || '', note: c.informed_note || '' });
COLL.cxchanges = async () => (await API.list('/cx/changes')).map(mapChange);
COLL.cxdocs = async () => (await API.list('/cx/documentation')).map(d => ({ id: d.id, clientId: d.client_id, client: d.client, saleNo: d.sale_no, plot: d.plot_number ? d.plot_number + (d.estate ? ', ' + d.estate : '') : '', status: d.status, opened: ms(d.opened_at), deadline: ms(d.deadline_at), daysLeft: d.days_left == null ? null : Number(d.days_left), untold: Number(d.untold_changes) || 0, changes: Number(d.changes) || 0, ready: ms(d.ready_at), collected: ms(d.collected_at), clientUpdate: ms(d.client_update_at), startedBy: d.started_by_name || '' }));
COLL.cxfeedback = async () => (await API.list('/cx/feedback')).map(f => ({ id: f.kind + f.id, kind: f.kind === 'csat' ? 'CSAT' : 'NPS', clientId: f.client_id, client: f.client, score: f.score, why: f.why || '', theme: f.theme || '', via: f.collected_via, milestone: f.milestone || '', ref: f.ref || '', at: ms(f.responded_at) }));
COLL.cxreviews = async () => (await API.list('/cx/reviews')).map(r => ({ id: r.id, clientId: r.client_id, client: r.client, left: r.left_review, type: r.review_type || '', date: day(r.review_date), note: r.note || '', by: r.recorded_by_name || '', at: ms(r.created_at) }));
COLL.cxthemes = async () => (await API.list('/cx/themes')).map(t => ({ id: t.key, ...t }));
COLL.cxrevstats = async () => [{ id: 'rs', ...(await API.get('/cx/reviews/stats')) }];
let CXM_MONTH = '';
COLL.cxmonthly = async () => { CXM_MONTH = CXM_MONTH || today().slice(0, 7); return [{ id: CXM_MONTH, ...(await API.get('/cx/reports/monthly', { month: CXM_MONTH })) }]; };

/* One client, everything: fetched when the client's page is opened, and again after a change. */
let CXP_ID = '';
COLL.cxprofile = async () => { const id = ROUTE.parts[2] || CXP_ID; CXP_ID = id; if (!id) return []; try { const p = await API.get('/cx/clients/' + id + '/profile'); return [{ ...p, id }]; } catch (e) { return []; } };
const cxProfile = id => DB.q('cxprofile').find(p => p.id === id) || null;
