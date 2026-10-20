'use strict';
/* ---------- notifications & outbox ---------- */
function notify(userId, title, body = '', link = '', critical = false) {
  if (!userId) return;
  const u = userById(userId);
  DB.add('notifications', { user: userId, title, body, link, read: false, critical, ts: Date.now() }, { quiet: true });
  const pref = (u && u.prefs) || { email: true, sms: false };
  if (critical || pref.email) DB.add('outbox', { channel: 'email', to: u ? u.email : userId, text: title + (body ? ' — ' + body : ''), ts: Date.now() }, { quiet: true });
  if (critical || pref.sms) DB.add('outbox', { channel: 'sms', to: u ? (u.phone || '') : '', text: title, ts: Date.now() }, { quiet: true });
}
function notifyRole(role, title, body, link, critical) { DB.d.users.filter(u => u.role === role && u.co.includes(CO)).forEach(u => notify(u.id, title, body, link, critical)); }
const unreadCount = () => DB.q('notifications').filter(n => n.user === SESS.uid && !n.read).length;
function sendExternal(channel, to, text) { DB.add('outbox', { channel, to, text, ts: Date.now() }, { quiet: true }); }
