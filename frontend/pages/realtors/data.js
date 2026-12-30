'use strict';
/* realtors: loaders for this module's data (COLL), what each route needs (NEEDS) and API-backed actions. */

const RLT_STAGE_IN = { entry_registered: 'Entry registered', onboarding: 'Onboarding in progress', ready_for_induction: 'Ready for induction', inducted: 'Inducted (Associate)', maverick: 'Maverick', inactive: 'Inactive', exited: 'Exited' };
const RLT_STAGE_OUT = Object.fromEntries(Object.entries(RLT_STAGE_IN).map(([k, v]) => [v, k]));
const RLT_SRC_IN = { referral: 'Referral', consultant_campaign: 'Ads: Consultant campaign', triconna_ads: 'Ads: Triconna brand', walk_in: 'Walk-in', organic: 'Organic' };
const RLT_SRC_OUT = Object.fromEntries(Object.entries(RLT_SRC_IN).map(([k, v]) => [v, k]));
/* The checklist screen's items -> the backend's checklist keys, in the order the work is done (an item is done when all its keys are). */
const RLT_ITEMS = { physical: ['physical_onboarding'], formB: ['form_b'], cbt1: ['cbt_1'], cbt2: ['cbt_2'], cbt3: ['cbt_3'], tour: ['site_tour'], docs: ['documents_verification'], formC: ['form_c'] };
const EVT_KIND_IN = { onboarding_session: 'Onboarding', cbt: 'CBT', site_tour: 'Site tour' };
const EVT_KIND_OUT = Object.fromEntries(Object.entries(EVT_KIND_IN).map(([k, v]) => [v, k]));
/* A CBT event says which CBT it is (CBT #1, #2 or #3); that is also the label of the event type. */
const evtType = e => e.kind === 'cbt' ? 'CBT #' + (e.cbt_no || 1) : EVT_KIND_IN[e.kind] || capWords(e.kind);
const isCbtEvent = e => /^CBT/.test(e.type);
const EVT_TYPES = ['Onboarding', 'CBT #1', 'CBT #2', 'CBT #3', 'Site tour'];
const RLT_DETAIL = {}, EVT_DETAIL = {};   // drawer details fetched on open, kept across list reloads

function rltChecklist(items) {
  items = items || {};
  return Object.fromEntries(Object.entries(RLT_ITEMS).map(([k, keys]) => { const ds = keys.map(x => items[x]); return [k, ds.every(Boolean) ? { done: true, date: day(ds.sort().slice(-1)[0]) } : { done: false }]; }));
}
const rltLevel = r => r.stage === 'maverick' || r.stage_before_inactive === 'maverick' ? 'Maverick' : r.stage === 'inducted' || r.stage_before_inactive === 'inducted' || r.inducted_at ? 'Associate' : '';
COLL.realtors = async () => (await API.all('/realtors')).map(r => {
  const checklist = rltChecklist(r.items);
  // Form C is approved at induction, so a realtor with everything else done is ready for it
  const ready = r.stage === 'onboarding' && Object.keys(RLT_ITEMS).every(k => k === 'formC' || checklist[k].done);
  return {
    id: r.id, name: r.name, phone: r.phone || '', email: r.email || '', stage: ready ? 'Ready for induction' : RLT_STAGE_IN[r.stage] || capWords(r.stage), apiStage: r.stage,
    source: RLT_SRC_IN[r.source] || capWords(r.source), sourceRef: r.source_realtor_id || r.source_campaign_id || r.source_staff_id || '', earnerType: r.referral_earner_type,
    upline: r.upline_id || '', batch: r.onboarding_batch || '', code: r.referral_code || '', level: rltLevel(r), heard: r.how_heard || '', address: r.home_address || '', checklist, apiItems: r.items || {},
    created: ms(r.created_at), lastActivity: ms(r.last_activity_at), inductedAt: ms(r.inducted_at), inductionRequested: !!r.induction_requested_at,
    tripayRef: r.tripay_realtor_ref || '', registeredBy: r.created_by || '', locked: true, ...(RLT_DETAIL[r.id] || {}),
  };
});
COLL.campaigns = async () => (await API.list('/realtors/campaigns')).map(c => ({
  id: c.id, name: c.name, kind: c.kind, consultant: c.consultant_name || '', contact: c.consultant_contact || '', platform: c.platform || '', start: day(c.starts_on), end: day(c.ends_on),
  budget: naira(c.budget_kobo), spend: naira(c.spend_kobo), code: c.slug, active: c.active, recruits: c.recruits, created: ms(c.created_at),
}));
const localDay = t => isoDate(new Date(t)); const localTime = t => new Date(t).toTimeString().slice(0, 5);
COLL.events = async () => (await API.list('/realtors/events', { from: addDays(today(), -730), to: addDays(today(), 365) })).map(e => ({
  id: e.id, title: e.title, type: evtType(e), venue: e.location || '', date: localDay(e.starts_at), time: localTime(e.starts_at), batch: e.batch || '',
  invited: e.invited, attended: e.attended, created: ms(e.created_at), ...(EVT_DETAIL[e.id] || {}),
}));
COLL.mktRecruitLinks = async () => (await API.list('/marketing/links')).filter(k => k.recruit_campaign_id);
/* The company's public form key: the Form A links carry it so the public page can submit. */
COLL.rltFormKey = async () => { const r = await API.maybe('/realtors/form-key'); return [{ id: 'key', key: r && r.form_key || '' }]; };
const rltFormKey = () => DB.get('rltFormKey', 'key')?.key || '';

NEEDS.realtors = (parts) => {
  const tab = parts[0] || 'pipeline';
  const base = ['realtors', 'campaigns'];
  return base.concat({ events: ['events'], network: ['sales', 'commissions'], leads: ['leads'], reports: ['events', 'sales', 'commissions'], formA: ['rltFormKey', 'forms'], sources: ['rltFormKey', 'mktRecruitLinks', 'mktCreatives'] }[tab] || []);
};

/* A deal is one purchase, not one plot: the plots bought together on Tri-Pay share one purchase reference and count once. */
const dealCount = sales => new Set(sales.map(s => s.tripayRef ? 'tp:' + s.tripayRef : s.id)).size;

/* Leads and sales name their realtor by Tri-OP id or by Tri-Pay reference; this finds either. */
const rltOf = ref => ref ? (DB.get('realtors', ref) || DB.q('realtors').find(r => r.tripayRef === ref || (r.code && r.code === ref))) : null;
const isRltRef = (r, ref) => !!ref && (ref === r.id || (r.tripayRef && ref === r.tripayRef) || (r.code && ref === r.code));

/* Drawer details: messages sent and source corrections. */
async function loadRealtorDetail(id) {
  const d = await API.get('/realtors/' + id);
  const camp = id => DB.get('campaigns', id)?.name; const rn = id => DB.get('realtors', id)?.name;
  const label = s => { if (!s) return ''; const src = RLT_SRC_IN[s.source] || s.source; return s.source === 'referral' ? src + ' · ' + (rn(s.source_realtor_id) || '—') : s.source_campaign_id ? src + ' · ' + (camp(s.source_campaign_id) || '—') : src; };
  RLT_DETAIL[id] = {
    comms: d.messages.slice().reverse().map(m => ({ ts: ms(m.created_at), channel: m.channel === 'sms' ? 'SMS' : capWords(m.channel), text: m.body, status: m.status })),
    sourceLog: d.source_corrections.map(c => ({ ts: ms(c.at), from: label(c.before), to: label(c.after), reason: c.reason })),
  };
  const r = DB.get('realtors', id); if (r) Object.assign(r, RLT_DETAIL[id]);
  return r;
}
/* Event invitees and attendance. */
async function loadEventDetail(id) {
  const d = await API.get('/realtors/events/' + id);
  EVT_DETAIL[id] = { invitees: d.invitees.map(i => i.id), attendance: Object.fromEntries(d.invitees.map(i => [i.id, i.status === 'attended'])), reminded: d.invitees.some(i => i.reminded_at) };
  const e = DB.get('events', id); if (e) Object.assign(e, EVT_DETAIL[id]);
  return e;
}
/* Ticks or unticks one of the screen's items: every backend key behind it. */
async function rltSetItem(id, k, done) {
  const r = DB.get('realtors', id); let out;
  for (const key of RLT_ITEMS[k]) { const has = !!(r && r.apiItems[key]); if (done !== has) out = await API.post('/realtors/' + id + '/checklist/' + key, { done }); }
  return out;
}

/* Form A also asks for the home address; the public page's own submit did not send it, so it is replaced here (this file loads after it). */
ACT['forma.submit'] = el => {
  const form = $('#forma'); const fields = [{ n: 'name', l: 'Full name', req: true }, { n: 'phone', l: 'Phone number', req: true }, { n: 'email', l: 'Email', req: true }, { n: 'address', l: 'Address' }, { n: 'refcode', l: 'Referral code' }, { n: 'heard', l: 'Heard' }, { n: 'agree', l: 'Consent', t: 'check', req: true }];
  const v = readForm(form, fields); if (!v) return; if (!v.agree) { toast('Please accept the data consent.', 'warn'); return; }
  const body = { name: v.name, phone: v.phone, email: v.email || undefined, address: (v.address || '').trim() || undefined, how_heard: v.heard || undefined, ref: (v.refcode || '').trim().toUpperCase() || undefined, c: el.dataset.camp || undefined, ml: el.dataset.ml || undefined };
  el.disabled = true;
  fetch(API_BASE + '/public/realtor-signup', { method: 'POST', headers: { 'content-type': 'application/json', 'x-form-key': el.dataset.k }, body: JSON.stringify(body) })
    .then(async r => { const d = await r.json().catch(() => null); if (!r.ok) throw new ApiError(r.status, d); return d; })
    .then(d => { $('#app').innerHTML = publicShell(d.already_registered ? card('Already registered', `<p>This phone number is already registered with the TARP network, so no new entry was created. Our team will contact you.</p>`) : card('Thank you', `<p style="font-size:16px;margin-bottom:8px">Your registration has been received, <b>${esc(v.name)}</b>.</p><p class="muted">We will contact you on ${esc(v.phone)} with your onboarding schedule. Reference ${esc(d.reference)}.</p>`)); })
    .catch(e => { el.disabled = false; toast(e.message, 'bad'); });
};
