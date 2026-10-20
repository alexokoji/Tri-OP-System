'use strict';
/* Realtor recruitment and network (M-RLT) */

const RLT_STAGES = ['Entry registered', 'Onboarding in progress', 'Ready for induction', 'Inducted (Associate)', 'Maverick', 'Inactive', 'Exited'];
const RLT_SOURCES = ['Referral', 'Ads: Consultant campaign', 'Ads: Triconna brand', 'Walk-in', 'Organic'];
const RLT_CHECK = [['formB', 'Form B'], ['physical', 'Physical onboarding'], ['cbt', 'Online CBT'], ['tour', 'Site tour or inspection'], ['formC', 'Form C (approved at induction)'], ['docs', 'Documents (photo, ID, proof of address)']];
const stagePill = s => spill(s, { 'Entry registered': 'info', 'Onboarding in progress': 'warn', 'Ready for induction': 'warn', 'Inducted (Associate)': 'ok', 'Maverick': 'dark', 'Inactive': 'mute', 'Exited': 'bad' }[s]);
const RLT_TABS = () => { const all = [{ k: 'pipeline', l: 'Pipeline' }, { k: 'events', l: 'Events' }, { k: 'sources', l: 'Sources and campaigns' }, { k: 'network', l: 'Network' }, { k: 'leads', l: 'Realtor leads' }, { k: 'reports', l: 'Reports' }, { k: 'formA', l: 'Form A links' }]; return modAccess('realtors') === 'self' ? all.filter(t => t.k === 'sources') : all; };
const rltW = () => can('rlt.write') && modAccess('realtors') === 'write';
const isTarpAdmin = () => can('approve.any') || (me().flags || []).includes('tarpadmin');
const rltBase = () => location.href.split('#')[0] + '#/f/form-a';
const sourceLabel = r => { if (r.source === 'Referral') return 'Referral · ' + (DB.get('realtors', r.sourceRef)?.name || '—'); if (r.source.startsWith('Ads')) return r.source + ' · ' + (DB.get('campaigns', r.sourceRef)?.name || '—'); if (r.source === 'Walk-in') return 'Walk-in · ' + userName(r.sourceRef); return r.source; };
const earner = r => r.source === 'Referral' ? (DB.get('realtors', r.sourceRef)?.name || '—') : r.source === 'Ads: Consultant campaign' ? (DB.get('campaigns', r.sourceRef)?.consultant || 'The Consultant') : 'Nobody';
const chkDone = r => RLT_CHECK.filter(([k]) => r.checklist?.[k]?.done).length;
APPROVAL_LABEL.sourcefix = 'Realtor source correction';
APPR.sourcefix = { ok(a) { const r = DB.get('realtors', a.ref); if (!r) return; DB.set('realtors', r.id, { source: a.meta.source, sourceRef: a.meta.ref, sourceLog: (r.sourceLog || []).concat([{ ts: Date.now(), from: sourceLabel(r), reason: a.meta.reason, by: a.steps.map(s => s.by).filter(Boolean).join(',') }]) }, { action: 'source-correction' }); const cm = a.meta.fromConsultant; if (cm) sendExternal('email', cm, 'Source corrected for realtor ' + r.name + '. Reason: ' + a.meta.reason); }, no() { } };

PAGES.realtors = (parts, q) => {
  const tl = RLT_TABS(); const tab = parts[0] && tl.find(t => t.k === parts[0]) ? parts[0] : tl[0].k;
  let body = ''; if (tab === 'pipeline') body = rltPipeline(); else if (tab === 'events') body = rltEvents(); else if (tab === 'sources') body = rltSources(); else if (tab === 'network') body = rltNetwork(); else if (tab === 'leads') body = rltLeads(); else if (tab === 'reports') body = rltReports(); else if (tab === 'formA') body = rltFormA();
  openFromQuery('r', id => openRealtor(id));
  const rs = DB.q('realtors');
  return pageHead({ title: `Realtors${pi('share', true)}and TARP network`, sub: `${rs.filter(r => !['Inactive', 'Exited'].includes(r.stage)).length} active in the pipeline · ${rs.filter(r => r.level).length} Associates and Mavericks`, acts: rltW() ? `<button class="btn" data-act="rlt.bulk">${icon('mail', 'sm')} Message realtors</button><button class="btn primary" data-act="rlt.new">${icon('plus', 'sm')} Register realtor</button>` : '' }) + tabs('realtors', tl, tab) + body;
};
