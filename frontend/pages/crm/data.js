'use strict';
/* crm: loaders for this module's data (COLL), what each route needs (NEEDS) and API-backed actions. */

/* Pipeline stages come from GET /pipeline (key <-> name). */
let CRM_STAGES = [];
const stageName = k => (CRM_STAGES.find(s => s.key === k) || {}).name || capWords(k);
const stageKey = n => (CRM_STAGES.find(s => s.name === n) || {}).key || String(n || '').toLowerCase();
async function loadStages() { if (CRM_STAGES.length) return; const r = await API.maybe('/pipeline'); CRM_STAGES = ((r && r.stages) || []).map(s => ({ key: s.key, name: s.name, won: s.is_won, lost: s.is_lost })); }

/* Lead sources: API keys <-> the names the screens use. */
const LEAD_SRC = [['website', 'Website form'], ['instagram', 'Instagram'], ['facebook', 'Facebook'], ['walk_in', 'Walk-in'], ['referral', 'Referral'], ['radio', 'Radio'], ['realtor', 'Realtor (Tri-Pay)'], ['csv_import', 'CSV import'], ['other', 'Other'], ['whatsapp', 'WhatsApp'], ['manual', 'Other']];
const srcIn = k => (LEAD_SRC.find(x => x[0] === k) || [])[1] || capWords(k || 'other');
const srcOut = n => (LEAD_SRC.find(x => x[1] === n) || [])[0] || String(n || 'other').toLowerCase().replace(/\W+/g, '_').slice(0, 40);
/* Interaction types (CRM-05): a phone call, an SMS, a visit, an email, a WhatsApp message and a note are different kinds. */
const INT_OUT = { Call: 'call', Visit: 'visit', Email: 'email', WhatsApp: 'whatsapp', SMS: 'sms', Note: 'note' };
const INT_IN = { call: 'Call', sms: 'SMS', visit: 'Visit', email: 'Email', whatsapp: 'WhatsApp', note: 'Note', inspection: 'Inspection' };
const CALL_OUTCOMES = ['Answered', 'No answer', 'Busy', 'Left a message', 'Wrong number'];
const KYC_DOCS = ['ID card', 'Proof of address', 'Passport photo'];
const isoAt = d => d ? new Date(d + 'T09:00:00').toISOString() : undefined;   // YYYY-MM-DD -> datetime for follow-ups
let LEAD_FORM_KEY = null;   // company web form key, for the shareable lead form link

/* Leads name their estate of interest as text; the screens use an estate id. */
const estateByName = n => n ? DB.q('estates').find(e => e.name.toLowerCase() === String(n).toLowerCase()) : null;
COLL.leads = async () => {
  const [rows] = await Promise.all([API.all('/leads'), loadStages(), DB.ensure(['estates']), LEAD_FORM_KEY ? null : API.maybe('/crm/lead-form').then(r => { LEAD_FORM_KEY = r && r.key; }).catch(() => null)]);
  return rows.map(l => ({
    id: l.id, name: l.name, phone: l.phone || '', email: l.email || '', source: srcIn(l.source), campaign: l.campaign || '', campaignId: l.campaign_id || '', campaignName: l.campaign_name || '', linkName: l.link_name || '', linkChannel: l.link_channel || '', creativeName: l.creative_name || '', creativeType: l.creative_type || '', tier: l.tier || '', score: l.score == null ? null : l.score, intake: l.intake || null, formRef: l.form_ref || '', budget: naira(l.budget_kobo),
    estateId: estateByName(l.property_interest)?.id || '', interest: l.property_interest || '', stage: stageName(l.stage_key), stageKey: l.stage_key,
    officer: l.assigned_to || '', created: ms(l.created_at), lastTouch: ms(l.last_activity_at), nextFollow: day(l.next_followup_at), lostReason: l.lost_reason || '',
    location: l.location || '', ready: l.ready_for_inspection === true ? 'yes' : l.ready_for_inspection === false ? 'no' : '', realtorId: l.realtor_ref || '', protectedUntil: day(l.protection_until), clientId: l.client_id || '', dupOf: l.duplicate_of || '', notes: '',
  }));
};
COLL.clients = async () => (await API.list('/clients')).map(c => ({
  id: c.id, name: c.name, phone: c.phone || '', email: c.email || '', address: c.address || '', officer: c.assigned_officer_id || '',
  kyc: KYC_DOCS.map(n => ({ name: n, ok: !!(c.kyc || {})[n] })), source: '', created: ms(c.created_at), purchases: c.purchases || 0,
  profile: c.profile || {}, payStatus: c.payment_status || '', hni: !!c.hni, residency: c.residency || '', lastContact: ms(c.last_contact_at), interest: c.product_interest || [],
}));
/* Interactions are fetched with a lead's or client's detail (there is no list of all of them) and kept here. */
COLL.interactions = async () => DB.d.interactions || [];
const mapInt = i => ({ id: i.id, leadId: i.lead_id || '', clientId: i.client_id || '', type: INT_IN[i.type] || capWords(i.type), note: i.summary, ts: ms(i.at), by: i.actor_id || 'system', direction: i.direction || '', minutes: i.duration_min == null ? null : Number(i.duration_min), outcome: i.outcome || '' });
/* "Call, outbound, 12 min, answered": what a logged call adds to its note */
const callInfo = i => i.type === 'WhatsApp' ? (i.direction ? capWords(i.direction) : '') : i.type === 'Call' ? [i.direction ? capWords(i.direction) : '', i.minutes != null ? i.minutes + ' min' : '', i.outcome].filter(Boolean).join(', ') : '';
function intsColl(kind, id) {
  const name = 'ints:' + kind + ':' + id;
  COLL[name] = COLL[name] || (async () => {
    const d = await API.get((kind === 'lead' ? '/leads/' : '/clients/') + id); const rows = (d.interactions || []).map(mapInt); const ids = new Set(rows.map(r => r.id));
    DB.d.interactions = (DB.d.interactions || []).filter(i => !ids.has(i.id) && i[kind + 'Id'] !== id).concat(rows);
    return [];
  });
  return name;
}
const reloadInts = (kind, id) => DB.reload(intsColl(kind, id));

/* Sales: one plot per sale in the API; the screens use plotIds. The schedule is the instalment plan published from Tri-Pay. */
const SALE_STATUS_IN = { cancelled: 'expired' };
COLL.sales = async () => (await API.list('/sales')).map(s => {
  const inst = s.installments || []; const dep = s.deposit_kobo > 0 && inst[0] && Number(inst[0].amount_kobo) === Number(s.deposit_kobo); const n = dep ? inst.length - 1 : inst.length;
  const schedule = inst.map((r, i) => { const k = dep ? i : i + 1; return { no: k, label: inst.length === 1 ? 'Outright payment' : dep && i === 0 ? 'Initial deposit' : 'Instalment ' + k + ' of ' + n, due: day(r.due_date), amount: naira(r.amount_kobo), paid: naira(r.paid_kobo) }; });
  return {
    id: s.id, no: s.sale_no, clientId: s.client_id, clientName: s.client_name, estateId: s.estate_id, plotIds: [s.plot_id], plotNumber: s.plot_number, planId: s.plan_ref || '', planName: s.plan_name || '—',
    months: inst.length > 1 ? n : 0, base: naira(s.price_kobo), total: naira(s.price_kobo), deposit: naira(s.deposit_kobo) || (schedule[0] ? schedule[0].amount : 0), schedule, paid: naira(s.paid_kobo),
    officer: s.officer_id || '', realtorId: s.realtor_ref || '', date: day(s.created_at), status: SALE_STATUS_IN[s.status] || s.status, leadId: s.lead_id || '', tripayRef: s.tripay_ref || '', history: [], created: ms(s.created_at),
  };
});
/* Sales targets for the month picked on the Targets tab: value from GET /crm/targets, count from the sales_count KPI. */
COLL.crmTargets = async () => {
  const m = UI.tgtMonth || monthKey(today());
  const [t, cnt] = await Promise.all([API.maybe('/crm/targets', { period: m }), perm('performance', 'view') ? API.list('/performance/targets', { period: m, kpi_key: 'sales_count' }) : []]);
  if (!t) return [];
  const count = id => Number((cnt.find(x => x.user_id === id && x.kpi_key === 'sales_count') || {}).target_value || 0);
  const rows = t.officers.map(o => ({ id: o.user_id + ':' + m, userId: o.user_id, month: m, value: naira(o.target_kobo || 0), count: count(o.user_id), hasTarget: o.target_kobo !== null }));
  return rows.concat([{ id: 'team:' + m, userId: 'team', month: m, value: naira(t.team.target_kobo || 0), count: sum(rows, r => r.count) }]);
};

/* Plot transfer, restructure and revocation requests (workflow 3), shown on the sale */
const REQ_LABEL = { transfer: 'Plot transfer', restructure: 'Plan restructure', revocation: 'Revocation' };
const REQ_STATUS = { pending: 'Waiting for approval', applied: 'Approved and applied', rejected: 'Rejected', returned: 'Returned' };
COLL.saleRequests = async () => (!perm('plot_requests', 'view') ? [] : await API.list('/sale-requests')).map(r => ({
  id: r.id, no: r.request_no, saleId: r.sale_id, type: r.type, status: r.status, reason: r.reason, toClient: r.to_client_name || '', planName: r.new_plan_name || '', refund: naira(r.refund_kobo), charges: naira(r.charges_kobo || 0), releasePlot: r.release_plot,
  by: r.requested_by, byName: r.requested_by_name || '', ts: ms(r.created_at), decidedAt: ms(r.decided_at), note: r.decision_note || '', approvalId: r.approval_id || '',
  letterType: r.letter_type || '', letterStatus: r.letter_status, letterCode: r.letter_code || '', result: r.result || {},
}));
/* An approved request changes the sale, its plot and the estate: refresh them when the decision is made on the Approvals screen. */
Object.assign(APPR_COLL, { transfer: 'sales', restructure: 'sales', revocation: 'sales' });
if (typeof decideAct === 'function') { const decideAct0 = decideAct; decideAct = function (id, verdict, note, ok) { const a = DB.get('approvals', id); const t = a && a.type; return decideAct0(id, verdict, note, ok).then(r => { if (['transfer', 'restructure', 'revocation'].includes(t)) DB.invalidate(['sales', 'plots', 'estates', 'reservations', 'saleRequests', 'clients']); return r; }); }; }

NEEDS.crm = (parts) => {
  const tab = parts[0] || 'pipeline'; const base = ['leads', 'clients', 'sales', 'estates', 'plots', 'reservations', 'realtors', 'payments', 'inspections', 'mktCampaigns'];
  if (tab === 'client') return base.concat(['tickets', 'commissions', 'approvals', 'docsLog', 'saleRequests', intsColl('client', parts[1])]);
  if (tab === 'sales') return base.concat(['commissions', 'approvals', 'docsLog', 'saleRequests']);
  if (tab === 'targets') return base.concat(['crmTargets']);
  return base;
};

/* Engine overrides (engine/sales.js). A sale is created on the server: a lead is converted (its first plot), and any
   further plots become sales for the same client, since the API records one plot per sale. Returns the new sales. */
async function createSale({ clientId, plotIds, planId, officer, realtorId, leadId, estateId }) {
  const e = estateOf(estateId); const plan = e && (e.plans || []).find(p => p.id === planId);
  const body = { plan_ref: plan ? plan.id : undefined, plan_name: plan ? plan.name : undefined, realtor_ref: realtorId || undefined };
  const ps = plotIds.slice(); const out = []; let cid = clientId;
  if (leadId) { const r = await API.post('/leads/' + leadId + '/convert', { ...body, plot_id: ps.shift() }); cid = r.client.id; out.push(r.sale); }
  for (const p of ps) out.push((await API.post('/sales', { ...body, client_id: cid, plot_id: p, officer_id: officer || undefined })).sale);
  return out;
}
/* Paid amounts and status are kept by the server; the cached sale is just reloaded. */
function refreshSale(s) { DB.invalidate(['sales']); return s; }
/* Leads and sales keep the Tri-Pay realtor_ref as realtorId; rltOf (realtors module) resolves it to a realtor. */
const crmRealtor = ref => !ref ? null : typeof rltOf === 'function' ? rltOf(ref) : DB.get('realtors', ref);
