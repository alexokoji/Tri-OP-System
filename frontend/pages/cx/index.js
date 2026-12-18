'use strict';
/* Customer experience (M-CX), performance management (M-PRF) and departmental reporting (M-RPT) */

/* ================= Customer experience ================= */
const CX_TABS_ALL = [{ k: 'clients', l: 'Clients' }, { k: 'tickets', l: 'Tickets' }, { k: 'appointments', l: 'Appointments' }, { k: 'follow', l: 'Follow-up' }, { k: 'documentation', l: 'Documentation' }, { k: 'sla', l: 'SLA' }, { k: 'surveys', l: 'Surveys & Notices' }, { k: 'reports', l: 'Reports' }];
const cxTabs = () => perm('appointments', 'view') ? CX_TABS_ALL : CX_TABS_ALL.filter(t => t.k !== 'appointments');
const TK_STATUS = ['Open', 'In progress', 'Waiting on client', 'Resolved', 'Closed'];
const TK_CATS = ['Documentation', 'Payment', 'Allocation', 'Site visit', 'Complaint', 'General enquiry'];
const cxW = () => can('cx.write') && modAccess('cx') === 'write';
const slaLeft = t => t.slaDue - Date.now();
const slaText = t => { if (['Resolved', 'Closed'].includes(t.status)) return t.resolvedAt && t.resolvedAt <= t.slaDue ? spill('Met SLA', 'ok') : spill('Missed SLA', 'bad'); const l = slaLeft(t); if (l < 0) return spill('Breached ' + Math.round(-l / 36e5) + 'h ago', 'bad'); const h = l / 36e5; return spill(h < 1 ? Math.round(h * 60) + ' min left' : Math.round(h) + 'h left', h < 4 ? 'warn' : 'mute'); };

PAGES.cx = (parts, q) => {
  if (parts[0] === 'client') return cxClientPage(parts[1]);
  const tab = parts[0] && cxTabs().some(t => t.k === parts[0]) ? parts[0] : 'clients'; const open = DB.q('tickets').filter(t => !['Resolved', 'Closed'].includes(t.status));
  let body = ''; if (tab === 'clients') body = cxClients(); else if (tab === 'tickets') body = cxTickets(); else if (tab === 'appointments') body = cxAppointments(); else if (tab === 'follow') body = cxFollow(); else if (tab === 'documentation') body = cxDocs(); else if (tab === 'reports') body = cxReports(); else if (tab === 'sla') body = cxSla(); else if (tab === 'surveys') body = cxSurveys();
  openFromQuery('t', id => openTicket(id));
  const acts = tab === 'clients' && cxMayLog() && perm('cx', 'create') ? `<button class="btn" data-act="cxc.check">${icon('check', 'sm')} Check Against Tri-Pay</button><button class="btn" data-act="cxc.import">${icon('upload', 'sm')} Upload Client List</button>` + (perm('crm', 'create') ? `<button class="btn primary" data-act="cxc.new">${icon('plus', 'sm')} New Client</button>` : '') : tab === 'appointments' ? (apptW() ? `<button class="btn primary" data-act="appt.new">${icon('plus', 'sm')} Book Appointment</button>` : '') + `<button class="btn" data-act="appt.sub">${icon('calendar', 'sm')} My Calendar</button>` : tab === 'clients' ? (perm('crm', 'create') ? `<button class="btn primary" data-act="cxc.new">${icon('plus', 'sm')} New Client</button>` : '') : ['follow', 'documentation', 'reports'].includes(tab) ? '' : (cxW() ? `<button class="btn primary" data-act="tk.new">${icon('plus', 'sm')} Log ticket</button>` : '');
  return sgPage('cx pg-sales-cx-' + tab, pageHead({ title: 'Customer Experience', sub: `${DB.q('clients').length} clients · ${open.length} open tickets · ${open.filter(t => t.breached).length} breached SLA`, acts }) + tabs('cx', withForms(cxTabs()), tab) + insStrip('cx', tab) + body);
};
