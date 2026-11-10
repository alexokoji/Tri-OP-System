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
PAGES.home = () => {
  const u = me(); const badges = { approvals: approvalCount(), chat: chatUnread() };
  const h = new Date().getHours(); const greet = h < 12 ? 'Good morning' : h < 17 ? 'Good afternoon' : 'Good evening';
  const cardFor = n => `<a class="hcard" href="#/${n.k}"><span class="hic">${icon(n.ic)}</span><span class="htx"><b>${esc(n.l)}</b><small>${esc(HOME_INFO[n.k] || '')}</small></span>${badges[n.k] ? `<em class="hbadge">${badges[n.k]}</em>` : ''}<span class="harr">${icon('chevr', 'sm')}</span></a>`;
  /* the NAV list has group labels ({ g }) followed by the areas in that group; the first two areas (Dashboard, My work) come before any label */
  const groups = []; let cur = { g: 'Start here', items: [] }; groups.push(cur);
  NAV.forEach(n => { if (n.g) { cur = { g: n.g, items: [] }; groups.push(cur); } else if (allowed(n.k)) cur.items.push(n); });
  const sections = groups.filter(g => g.items.length).map(g => `<section class="hgrp"><h2>${esc(g.g)}</h2><div class="hgrid">${g.items.map(cardFor).join('')}</div></section>`).join('');
  return `<div class="homepage">${pageHead({ title: `${greet},${pi('user', true)}${esc(u.name.split(' ')[0])}`, sub: esc(u.title || u.roleLabel) + ' · ' + esc(company().name) + ' · ' + fmtDate(isoDate(Date.now())) })}${sections}</div>`;
};
