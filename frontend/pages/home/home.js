'use strict';
/* Home: all modules on one page. One card for every area the person may open; pressing a card opens that area.
   It is no longer the first screen: sign-in goes straight to the dashboard, and this page is reached from "All modules" under More in the icon bar. */
const HOME_INFO = {
  dashboard: 'Your business at a glance', mywork: 'Your tasks, approvals and to-dos',
  inventory: 'Estates, plots, titles and inspections', crm: 'Leads, clients, sales and targets', realtors: 'Realtor network, events and Form A', cx: 'Clients, tickets, SLA and surveys',
  finance: 'Payments, collections, invoices and expenses', accounting: 'Books, journals, bank and period close',
  hr: 'Staff, leave, attendance and documents', performance: 'Scorecards, KPIs and appraisals', learning: 'Programmes, tests and certificates',
  work: 'Tasks, projects, timesheets and issues', reports: 'Weekly reports and the executive digest', chat: 'Channels, direct messages and calls', library: 'Upload and share files with departments', forms: 'Build forms, publish them on a link and read the responses',
  approvals: 'Everything waiting for your decision', admin: 'Users, roles, settings and audit log'
};
const HOME_ARROW = '<svg class="harr" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>';
PAGES.home = () => {
  const badges = { approvals: approvalCount(), chat: chatUnread() };
  const cardFor = n => `<a class="hcard" href="#/${n.k}"><span class="htop"><span class="hic">${icon(n.ic)}</span>${badges[n.k] ? `<em class="hbadge" aria-label="${badges[n.k]} waiting">${badges[n.k]}</em>` : ''}${HOME_ARROW}</span><b>${esc(n.l)}</b><small>${esc(HOME_INFO[n.k] || '')}</small></a>`;
  const cards = NAV.filter(n => n.k && allowed(n.k)).map(cardFor).join('');
  return `<div class="homepage"><div class="hhero"><div class="hco">${esc(company().name)}</div><h1>What would you like to do <span>today</span>?</h1><p>Choose from the menu below to begin.</p></div><div class="hgrid">${cards}</div></div>`;
};
