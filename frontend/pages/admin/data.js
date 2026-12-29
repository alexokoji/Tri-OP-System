'use strict';
/* admin: loaders for this module's data (COLL), what each route needs (NEEDS) and API-backed actions. */

/* Users with sign-in status, two-factor and role keys (GET /admin/users) */
COLL.adminUsers = async () => {
  if (!perm('admin', 'manage_users')) return [];
  const rows = await API.list('/admin/users'); await DB.ensure(['depts', 'roles']);
  const rname = k => DB.get('roles', k)?.name || capWords(k);
  return rows.map(u => ({ id: u.id, name: u.full_name, email: u.email, phone: u.phone || '', status: u.status, off: u.status !== 'active', deptId: u.department_id || '', dept: DB.get('depts', u.department_id)?.name || '',
    manager: u.line_manager_id || '', totp: !!u.totp_enabled, expires: day(u.expires_at), roles: u.roles || [], role: screenRole(u.roles), roleKey: ROLE_RANK.find(r => (u.roles || []).includes(r)) || (u.roles || [])[0] || '',
    roleLabel: (u.roles || []).map(rname).join(', ') || 'No role', tfaRequired: (u.roles || []).some(k => DB.get('roles', k)?.tfa), isRoot: !!u.is_root_admin, created: ms(u.created_at) }));
};
/* Roles with their permission grants (GET /admin/roles) and the permissions catalog */
COLL.adminRoles = async () => perm('admin', 'manage_roles') ? (await API.list('/admin/roles')).map(r => ({ id: r.id, key: r.key, name: r.name, description: r.description || '', tfa: !!r.requires_mfa, groupWide: !!r.group_wide, system: !!r.is_system, users: r.users, permissions: r.permissions || [] })) : [];
COLL.permCatalog = async () => perm('admin', 'manage_roles') ? (await API.maybe('/admin/permissions/catalog')) || {} : {};
/* Company settings (GET /admin/company); the screens' DB.setting() names are filled from them */
const SETTING_MAP = { reservationDays: 'reservation_days', lateTime: 'work_start', staleLeadHours: 'stale_lead_hours', protectionDays: 'realtor_protection_days', realtorStallDays: 'realtor_stall_days', retentionDays: 'chat_retention_days', stdPlotMin: 'standard_plot_min_sqm', stdPlotMax: 'standard_plot_max_sqm' };
COLL.company = async () => {
  if (!perm('admin', 'manage_settings')) return null;
  const c = await API.get('/admin/company'); const s = c.settings || {};
  Object.entries(SETTING_MAP).forEach(([k, a]) => { if (s[a] != null) DB.setSetting(k, s[a]); });
  DB.setSetting('reqInspect', s.require_inspection_for_purchase !== false);
  DB.setSetting('assignRule', s.assignment_mode === 'manual' ? 'manual' : 'round-robin');
  if (s.office_networks) DB.setSetting('officeIp', s.office_networks.join(', '));
  await loadSharedSettings();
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
COLL.mailCfg = async () => perm('admin', 'manage_settings') ? await API.maybe('/admin/messaging/email-settings') : null;
COLL.msgStatus = async () => perm('admin', 'manage_settings') ? await API.maybe('/admin/messaging/status') : null;

/* ---- PLT-03 document templates and the register of issued documents ---- */
let MERGE_FIELDS = [];
COLL.templates = async () => {
  if (!perm('documents', 'templates')) return [];
  const r = await API.get('/documents/templates'); MERGE_FIELDS = r.merge_fields || [];
  return r.data.map(t => ({ id: t.type, type: t.type, name: t.name, body: t.body, isDefault: !!t.is_default, upd: ms(t.updated_at) }));
};
COLL.docsLog = async () => perm('documents', 'view') ? (await API.list('/documents', { page_size: 200 })).map(mapDoc) : [];

/* ---- PLT-05 lookup lists, numbering, API tokens; settings every screen needs ---- */
COLL.lookups = async () => (await API.list('/lookups')).map(l => ({ id: l.key, key: l.key, label: l.label, hint: l.hint, values: l.values, custom: l.customised }));
COLL.seqs = async () => perm('admin', 'manage_settings') ? (await API.list('/admin/numbering')).map(n => ({ id: n.key, key: n.key, name: n.label, prefix: n.prefix, pad: n.pad, policy: n.reset_policy, fy: n.fy, next: n.next_value, last: n.last_used, nextNo: n.next_number })) : [];
COLL.apiTokens = async () => perm('integrations', 'manage') ? (await API.list('/admin/api-tokens')).map(t => ({ id: t.id, name: t.name, prefix: t.token_prefix, role: t.role_key, created: ms(t.created_at), by: t.created_by_name || '', expires: ms(t.expires_at), lastUsed: ms(t.last_used_at), uses: Number(t.use_count), revoked: ms(t.revoked_at) })) : [];
/* The company-wide figures (VAT, WHT, approval limit, commission rates) are read by every role and filled into DB.setting() for the screens. */
async function loadSharedSettings() {
  const s = await API.maybe('/settings/shared'); if (!s) return;
  DB.setSetting('vatRate', s.vat_rate); DB.setSetting('whtRate', s.wht_rate); DB.setSetting('secondApprovalAmount', naira(s.second_approval_amount_kobo)); DB.setSetting('followupHours', s.followup_hours);
  DB.setSetting('commissionRates', { L1: s.commission_rates.level_1, L2: s.commission_rates.level_2, L3: s.commission_rates.level_3, Referral: s.commission_rates.referral ?? 3 }); DB.setSetting('companyAddress', s.company_address || '');
  if (s.work_start) DB.setSetting('lateTime', s.work_start);
  DB.setSetting('collectionsManagerDays', s.collections_manager_days); DB.setSetting('collectionsHodDays', s.collections_hod_days); DB.setSetting('collectionsDefaultDays', s.collections_default_days);
}
{ const baseStart = startSession; startSession = async function () { const ok = await baseStart(); if (ok) { await Promise.all([DB.ensure(['lookups']), loadSharedSettings()]).catch(() => { }); } return ok; }; }

/* ---- DSH-05 scheduled reports ---- */
COLL.schedules = async () => perm('scheduled_reports', 'view') ? (await API.list('/scheduled-reports')).map(s => ({ id: s.id, name: s.name, key: s.report_key, frequency: s.frequency, time: s.send_time, weekday: s.weekday, dom: s.day_of_month, recipients: (s.recipient_user_ids || []), emails: s.recipient_emails || [], who: (s.recipients || []).map(r => r.name), active: !!s.active, next: ms(s.next_run_at), last: ms(s.last_run_at), lastStatus: s.last_status || '' })) : [];
COLL.reportKinds = async () => perm('scheduled_reports', 'view') ? (await API.list('/scheduled-reports/kinds')) : [];

/* ---- PLT-06 data administration ---- */
COLL.integrity = async () => perm('data', 'integrity') ? ((await API.maybe('/data/integrity')) || { checks: [] }).checks.map(c => ({ id: c.key, key: c.key, label: c.label, count: c.count, items: c.items })) : [];
COLL.bin = async () => perm('data', 'bin') ? (await API.list('/data/bin')).map(b => ({ id: b.id, entity: b.entity, c: b.type, name: b.name, at: ms(b.deleted_at), by: b.deleted_by || '', byName: b.deleted_by_name || '' })) : [];
COLL.dupes = async () => perm('data', 'merge') ? (await API.list('/data/duplicates/clients')).map(g => ({ id: g.phone, phone: g.phone, clients: g.clients })) : [];
COLL.importRuns = async () => perm('data', 'import') || perm('data', 'migrate') ? (await API.list('/data/imports')).map(r => ({ id: r.id, kind: r.kind, mode: r.mode, file: r.filename, status: r.status, total: r.total_rows, ok: r.ok_rows, bad: r.error_rows, created: r.created_count, updated: r.updated_count, at: ms(r.created_at), by: r.by_name || '' })) : [];
COLL.exceptions = COLL.exceptions || (async () => []);

const ADM_NEEDS = {
  users: ['adminUsers'], roles: ['adminRoles', 'permCatalog'], org: ['depts', 'users'], rules: ['rules'], settings: ['company', 'schedules', 'reportKinds', 'seqs'], hrpolicy: ['hrpolicy', 'leaveTypes', 'loanSettings'], templates: ['templates', 'docsLog'], lookups: ['lookups'],
  integrations: ['tripayOutbox', 'tripayInbound', 'msgOutbox', 'msgStatus', 'mailCfg', 'tripayCfg', 'apiTokens', 'roles', 'intKeys', 'intScopes', 'intEvents', 'intHooks'], data: ['integrity', 'bin', 'dupes', 'importRuns', 'adminUsers'], chat: ['chatAdminChannels', 'company'], audit: ['audit'],
};
NEEDS.admin = (parts) => { const tl = ADM_TABS(); const tab = parts[0] && tl.find(t => t.k === parts[0]) ? parts[0] : tl[0].k; return ADM_NEEDS[tab] || []; };

/* After a change to people or departments, the directory (names, roles, managers) is fetched again;
   list 'users', 'depts' and 'companies' in the action's reload so they are refilled from it. */
function reloadDirectory() { directory(true); }
