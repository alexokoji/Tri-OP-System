'use strict';
/* Sales and CRM (M-CRM) */

const lk = (k, d) => { const l = DB.q('lookups').find(x => x.key === k); return l ? l.values : d; };
const LEAD_STAGES = () => CRM_STAGES.length ? CRM_STAGES.map(s => s.name) : lk('leadStages', ['New', 'Contacted', 'Inspection', 'Negotiation', 'Reserved', 'Won', 'Lost']);
const LEAD_SOURCES = () => lk('leadSources', ['Website form', 'Instagram', 'Facebook', 'Walk-in', 'Referral', 'Radio', 'Realtor (Tri-Pay)', 'CSV import', 'Other']);
const CRM_TABS = [{ k: 'pipeline', l: 'Pipeline' }, { k: 'leads', l: 'Leads' }, { k: 'clients', l: 'Clients' }, { k: 'sales', l: 'Sales' }, { k: 'inspections', l: 'Site Inspections' }, { k: 'calls', l: 'Call List' }, { k: 'targets', l: 'Targets' }];
const crmW = () => can('crm.write') && modAccess('crm') === 'write';

PAGES.crm = (parts, q) => {
  const tab = parts[0] || 'pipeline'; if (tab === 'client') return clientPage(parts[1]);
  const acts = crmW() ? `<button class="btn" data-act="lead.import">${icon('upload', 'sm')} Import CSV</button><button class="btn primary" data-act="lead.new">${icon('plus', 'sm')} New lead</button>` : '';
  const stages = LEAD_STAGES(); const open = DB.q('leads').filter(l => !['Won', 'Lost'].includes(l.stage));
  let body = ''; if (tab === 'pipeline') body = crmBoard(); else if (tab === 'leads') body = crmLeads(); else if (tab === 'clients') body = crmClients(); else if (tab === 'sales') body = crmSales(); else if (tab === 'inspections') body = invInspections(); else if (tab === 'calls') body = crmCalls(); else if (tab === 'targets') body = crmTargets();
  openFromQuery('l', id => openLead(id)); openFromQuery('s', id => openSale(id));
  return sgPage('crm pg-sales-crm-' + tab, pageHead({ title: `Sales${pi('users', true)}and CRM`, sub: `${open.length} open leads · ${DB.q('clients').length} clients · ${DB.q('sales').filter(s => ['active', 'pending'].includes(s.status)).length} active sales`, acts }) + tabs('crm', withForms(CRM_TABS), tab) + insStrip('crm', tab) + body);
};
