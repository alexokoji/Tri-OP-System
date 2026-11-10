'use strict';
/* Home: the first screen after sign-in. One card for every area the person may open; pressing a card opens that area.
   There is no sidebar: the Home button in the top bar brings you back here from any page. */
const HOME_INFO = {
  dashboard: 'Your business at a glance', mywork: 'Your tasks, approvals and to-dos',
  inventory: 'Estates, plots, titles and inspections', crm: 'Leads, clients, sales and targets', realtors: 'Realtor network, events and Form A', cx: 'Tickets, SLA and surveys',
  finance: 'Payments, collections, invoices and expenses', accounting: 'Books, journals, bank and period close',
  hr: 'Staff, leave, attendance and documents', performance: 'Scorecards, KPIs and appraisals', learning: 'Programmes, tests and certificates',
  work: 'Tasks, projects, timesheets and issues', reports: 'Weekly reports and the executive digest', chat: 'Channels and direct messages',
  approvals: 'Everything waiting for your decision', admin: 'Users, roles, settings and audit log'
};
/* Each area gets its own soft colour so the cards are easy to tell apart: [icon colour]. The tile behind the icon is a pale mix of the same colour. */
const HOME_TINT = {
  dashboard: '#008C38', mywork: '#0E9F8E', inventory: '#E8820C', crm: '#2F6FE0', realtors: '#7B4FD6', cx: '#D6409F',
  finance: '#2E9E1F', accounting: '#4A57D8', hr: '#D98A00', performance: '#C99A06', learning: '#D6403A',
  work: '#1E88C8', reports: '#5B7385', chat: '#8A4FD6', approvals: '#0E9F5A', admin: '#4D5B66'
};
const HOME_ARROW = '<svg class="harr" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12h14M13 6l6 6-6 6"/></svg>';
PAGES.home = () => {
  const badges = { approvals: approvalCount(), chat: chatUnread() };
  const cardFor = n => `<a class="hcard" href="#/${n.k}" style="--f:${HOME_TINT[n.k] || '#008C38'}"><span class="htop"><span class="hic">${icon(n.ic)}</span>${badges[n.k] ? `<em class="hbadge" aria-label="${badges[n.k]} waiting">${badges[n.k]}</em>` : ''}${HOME_ARROW}</span><b>${esc(n.l)}</b><small>${esc(HOME_INFO[n.k] || '')}</small></a>`;
  const cards = NAV.filter(n => n.k && allowed(n.k)).map(cardFor).join('');
  return `<div class="homepage"><div class="hhero"><div class="hco">${esc(company().name)}</div><h1>What would you like to do <span>today</span>?</h1><p>Choose from the menu below to begin.</p></div><div class="hgrid">${cards}</div></div>`;
};
