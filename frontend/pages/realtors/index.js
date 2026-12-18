'use strict';
/* Realtor recruitment and network (M-RLT) */

const RLT_STAGES = ['Entry registered', 'Onboarding in progress', 'Ready for induction', 'Inducted (Associate)', 'Maverick', 'Inactive', 'Exited'];
const RLT_SOURCES = ['Referral', 'Ads: Consultant campaign', 'Ads: Triconna brand', 'Walk-in', 'Organic'];
const RLT_CHECK = [['physical', 'Physical onboarding'], ['formB', 'Form B'], ['cbt1', 'CBT #1'], ['cbt2', 'CBT #2'], ['cbt3', 'CBT #3'], ['tour', 'Site tour'], ['docs', 'Documents verification'], ['formC', 'Form C (approved at induction)']];
const stagePill = s => spill(s, { 'Entry registered': 'info', 'Onboarding in progress': 'warn', 'Ready for induction': 'warn', 'Inducted (Associate)': 'ok', 'Maverick': 'dark', 'Inactive': 'mute', 'Exited': 'bad' }[s]);
const RLT_TABS = () => { const all = RLT_TABS_BASE(); return modAccess('realtors') === 'self' ? all.filter(t => t.k === 'sources') : all; };
const RLT_TABS_BASE = () => { const all = [{ k: 'pipeline', l: 'Pipeline' }, { k: 'all', l: 'Realtors' }, { k: 'events', l: 'Events' }, { k: 'sources', l: 'Sources & Campaigns' }, { k: 'network', l: 'Network' }, { k: 'leads', l: 'Realtor Leads' }, { k: 'reports', l: 'Reports' }, { k: 'formA', l: 'Form Links' }]; return modAccess('realtors') === 'self' ? all.filter(t => t.k === 'sources') : all; };
const rltW = () => can('rlt.write') && modAccess('realtors') === 'write';
const isTarpAdmin = () => perm('realtors', 'induct');
const rltBase = () => location.href.split('#')[0] + '#/f/form-a' + (rltFormKey() ? '?k=' + rltFormKey() : '');
const rltLink = (p, v) => rltBase() + (rltFormKey() ? '&' : '?') + p + '=' + v;
const sourceLabel = r => { if (r.source === 'Referral') return 'Referral · ' + (DB.get('realtors', r.sourceRef)?.name || '—'); if (r.source.startsWith('Ads')) return r.source + ' · ' + (DB.get('campaigns', r.sourceRef)?.name || '—'); if (r.source === 'Walk-in') return 'Walk-in · ' + userName(r.sourceRef); return r.source; };
const earner = r => r.earnerType === 'none' ? 'Nobody' : r.source === 'Referral' ? (DB.get('realtors', r.sourceRef)?.name || '—') : r.source === 'Ads: Consultant campaign' ? (DB.get('campaigns', r.sourceRef)?.consultant || 'The Consultant') : 'Nobody';
const chkDone = r => RLT_CHECK.filter(([k]) => r.checklist?.[k]?.done).length;
APPROVAL_LABEL.sourcefix = 'Realtor source correction';
APPROVAL_LABEL.realtor_source_correction = 'Realtor source correction';   // the server applies an approved correction and notifies the Consultant

PAGES.realtors = (parts, q) => {
  const tl = RLT_TABS(); const tab = parts[0] && tl.find(t => t.k === parts[0]) ? parts[0] : tl[0].k;
  let body = ''; if (tab === 'pipeline') body = rltPipeline(); else if (tab === 'all') body = rltAll(); else if (tab === 'events') body = rltEvents(); else if (tab === 'sources') body = rltSources(); else if (tab === 'network') body = rltNetwork(); else if (tab === 'leads') body = rltLeads(); else if (tab === 'reports') body = rltReports(); else if (tab === 'formA') body = rltFormA();
  openFromQuery('r', id => openRealtor(id));
  const rs = DB.q('realtors');
  return sgPage('rlt pg-sales-rlt-' + tab, pageHead({ title: 'TARP Network', sub: `${rs.filter(r => !['Inactive', 'Exited'].includes(r.stage)).length} active in the pipeline · ${rs.filter(r => r.level).length} Associates and Mavericks`, acts: rltW() ? `${tab === 'pipeline' && isTarpAdmin() ? `<button class="btn" data-act="rlt.import">${icon('upload', 'sm')} Import CSV</button>` : ''}<button class="btn" data-act="rlt.bulk">${icon('mail', 'sm')} Message realtors</button><button class="btn primary" data-act="rlt.new">${icon('plus', 'sm')} Register realtor</button>` : '' }) + tabs('realtors', tl, tab) + insStrip('realtors', tab) + body);
};
