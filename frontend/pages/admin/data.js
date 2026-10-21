'use strict';
/* admin: loaders for this module's data (COLL), what each route needs (NEEDS) and API-backed actions. */

/* Users with sign-in status, two-factor and role keys (GET /admin/users) */
COLL.adminUsers = async () => {
  if (!perm('admin', 'manage_users')) return [];
  const rows = await API.list('/admin/users'); await DB.ensure(['depts', 'roles']);
  const rname = k => DB.get('roles', k)?.name || capWords(k);
  return rows.map(u => ({ id: u.id, name: u.full_name, email: u.email, phone: u.phone || '', status: u.status, off: u.status !== 'active', deptId: u.department_id || '', dept: DB.get('depts', u.department_id)?.name || '',
    manager: u.line_manager_id || '', totp: !!u.totp_enabled, expires: day(u.expires_at), roles: u.roles || [], role: screenRole(u.roles), roleKey: ROLE_RANK.find(r => (u.roles || []).includes(r)) || (u.roles || [])[0] || '',
    roleLabel: (u.roles || []).map(rname).join(', ') || 'No role', tfaRequired: (u.roles || []).some(k => DB.get('roles', k)?.tfa), created: ms(u.created_at) }));
};
/* Roles with their permission grants (GET /admin/roles) and the permissions catalog */
COLL.adminRoles = async () => perm('admin', 'manage_roles') ? (await API.list('/admin/roles')).map(r => ({ id: r.id, key: r.key, name: r.name, description: r.description || '', tfa: !!r.requires_mfa, groupWide: !!r.group_wide, system: !!r.is_system, users: r.users, permissions: r.permissions || [] })) : [];
COLL.permCatalog = async () => perm('admin', 'manage_roles') ? (await API.maybe('/admin/permissions/catalog')) || {} : {};
/* Company settings (GET /admin/company); the screens' DB.setting() names are filled from them */
const SETTING_MAP = { reservationDays: 'reservation_days', lateTime: 'work_start', staleLeadHours: 'stale_lead_hours', protectionDays: 'realtor_protection_days', realtorStallDays: 'realtor_stall_days', retentionDays: 'chat_retention_days' };
COLL.company = async () => {
  if (!perm('admin', 'manage_settings')) return null;
  const c = await API.get('/admin/company'); const s = c.settings || {};
  Object.entries(SETTING_MAP).forEach(([k, a]) => { if (s[a] != null) DB.setSetting(k, s[a]); });
  DB.setSetting('assignRule', s.assignment_mode === 'manual' ? 'manual' : 'round-robin');
  if (s.office_networks) DB.setSetting('officeIp', s.office_networks.join(', '));
  return c;
};
/* Audit trail (GET /audit), oldest first like the prototype's log; the latest 1,000 entries */
COLL.audit = async () => {
  if (!perm('audit', 'view')) return [];
  const out = []; for (let page = 1; page <= 5; page++) { const rows = await API.list('/audit', { page, page_size: 200 }); out.push(...rows); if (rows.length < 200) break; }
  const detail = a => { const m = a.meta || a.after || {}; if (typeof m !== 'object') return String(m); return Object.entries(m).filter(([, v]) => v != null && typeof v !== 'object').map(([k, v]) => [k, /^[0-9a-f-]{36}$/.test(String(v)) ? (userById(v) ? userName(v) : null) : v]).filter(([, v]) => v != null).slice(0, 4).map(([k, v]) => capWords(k) + ': ' + v).join(' · '); };
  return out.reverse().map(a => ({ id: 'a' + a.id, ts: ms(a.at), user: a.actor_id || 'system', name: a.actor_name || 'System', action: a.action, entity: a.entity, entityId: a.entity_id || '', detail: detail(a) }));
};
COLL.chatAdminChannels = async () => perm('chat', 'manage') ? (await API.list('/chat/admin/channels')).map(c => ({ id: c.id, name: c.name, type: c.kind, members: c.members, n: c.messages, retention: c.retention_days, archived: !!c.archived_at, last: ms(c.last_message_at) })) : [];
COLL.msgStatus = async () => perm('admin', 'manage_settings') ? await API.maybe('/admin/messaging/status') : null;

/* Not on the server yet: document templates are the built-in defaults below; lookups, schedules and exceptions are empty. */
COLL.templates = async () => DOC_TEMPLATES.map(t => ({ ...t }));
COLL.lookups = async () => [];
COLL.schedules = async () => [];
COLL.exceptions = async () => [];
const DOC_TEMPLATES = [
  { id: 'tpl_receipt', type: 'receipt', name: 'Payment receipt', body: '<p>{{date}}</p><p>Received from <b>{{client.name}}</b> the sum of <b>{{payment.amountF}}</b> on {{payment.dateF}} towards sale {{sale.no}} ({{estate.name}}, plot {{plotsText}}).</p><p>Contract value {{sale.totalF}} · paid to date {{sale.paidF}} · balance {{balanceF}}.</p><p>Receipt no. {{payment.receiptNo}}</p>' },
  { id: 'tpl_offer', type: 'offer', name: 'Offer letter', body: '<p>{{date}}</p><p>Dear {{client.name}},</p><p>We are pleased to offer you plot {{plotsText}} at {{estate.name}} for {{sale.totalF}}, payable as agreed in your payment plan. A deposit of {{sale.depositF}} secures the offer.</p><p>Your sales officer is {{officer}}.</p><p>Yours faithfully,<br>{{company.name}}</p>' },
  { id: 'tpl_allocation', type: 'allocation', name: 'Allocation letter', body: '<p>{{date}}</p><p>Dear {{client.name}},</p><p>This is to confirm that plot {{plotsText}} at {{estate.name}} has been allocated to you under sale {{sale.no}}.</p><p>Yours faithfully,<br>{{company.name}}</p>' },
  { id: 'tpl_revocation', type: 'revocation', name: 'Revocation notice', body: '<p>{{date}}</p><p>Dear {{client.name}},</p><p>Sale {{sale.no}} for plot {{plotsText}} at {{estate.name}} has been revoked. A refund of {{refund}} will be processed.</p><p>Yours faithfully,<br>{{company.name}}</p>' },
  { id: 'tpl_ack', type: 'ack', name: 'Acknowledgement', body: '<p>{{date}}</p><p>Dear {{client.name}},</p><p>We acknowledge your purchase under sale {{sale.no}} ({{estate.name}}, plot {{plotsText}}). Balance outstanding: {{balanceF}}.</p><p>{{company.name}}</p>' },
];

const ADM_NEEDS = {
  users: ['adminUsers'], roles: ['adminRoles', 'permCatalog'], org: [], rules: ['rules'], settings: ['company', 'schedules'], templates: ['templates', 'docsLog'], lookups: ['lookups'],
  integrations: ['tripayOutbox', 'tripayInbound', 'msgOutbox', 'msgStatus'], data: ['sales', 'plots', 'payments', 'journals', 'clients', 'estates', 'accounts'], chat: ['chatAdminChannels', 'company'], audit: ['audit'],
};
NEEDS.admin = (parts) => { const tl = ADM_TABS(); const tab = parts[0] && tl.find(t => t.k === parts[0]) ? parts[0] : tl[0].k; return ADM_NEEDS[tab] || []; };

/* After a change to people or departments, the directory (names, roles, managers) is fetched again;
   list 'users', 'depts' and 'companies' in the action's reload so they are refilled from it. */
function reloadDirectory() { directory(true); }

/* ---- documents engine (engine/documents.js): letters are generated in the browser from loaded records.
   There is no register of issued documents on the server yet, so a verification code only opens in this browser. ---- */
function issueDoc(type, o) {
  const tpl = (DB.q('templates').length ? DB.q('templates') : DOC_TEMPLATES).find(t => t.type === type); let ctx; try { ctx = docContext(type, o); } catch (e) { console.warn(e); ctx = { client: o.client || {}, sale: {}, payment: {} }; }
  const code = 'TRC-' + (Math.random().toString(36).slice(2, 6) + Date.now().toString(36).slice(-4)).toUpperCase();
  const html = tpl ? fillTpl(tpl.body, ctx) : '<p>No template configured for ' + esc(type) + '.</p>';
  return DB.add('docsLog', { code, type, title: tpl ? tpl.name : capWords(type), ref: (o.payment?.id) || (o.sale?.id) || '', html, ts: Date.now(), issuedBy: SESS.uid || 'system', client: (ctx.client && ctx.client.name) || '', saleNo: (ctx.sale && ctx.sale.no) || '' });
}
function docSheet(d) {
  const c = company();
  return `<div class="doc"><div class="lh"><div class="row" style="gap:12px"><span style="width:42px;display:block">${logoSvg('#008C38').replace('#001F10', '#fff')}</span><b>${esc(c.name)}</b></div><span class="small">${esc(c.address || '')}</span></div><div class="qr">${qrSvg(verifyUrl(d.code))}<div class="small" style="text-align:center;margin-top:2px">${esc(d.code)}</div></div><h2 style="font-size:19px;margin-bottom:12px">${esc(d.title)}</h2>${d.html}<div class="foot">Reference ${esc(d.code)} · Issued ${fmtDT(d.ts)}</div></div>`;
}
function openDoc(code) {
  const d = (DB.d.docsLog || []).find(x => x.code === code); if (!d) return toast('This document was issued in another session. Issued documents are not kept on the Tri-OP server yet.', 'warn');
  openModal({ title: esc(d.title), xl: true, body: docSheet(d), foot: `<button class="btn" data-act="ov.close">Close</button><button class="btn primary" data-act="doc.print" data-code="${code}">${icon('download', 'sm')} Print or save PDF</button>`, live: false });
}
