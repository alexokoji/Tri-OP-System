'use strict';
/* ----- Marketing: overview, campaigns, spend, tracking links, content calendar, audiences and broadcasts ----- */

const MKT_TABS = () => [{ k: 'overview', l: 'Overview' }, { k: 'campaigns', l: 'Campaigns' }, { k: 'spend', l: 'Budget & Spend' }, { k: 'links', l: 'Tracking Links' }, { k: 'content', l: 'Content Calendar' }, { k: 'audiences', l: 'Audiences & Messages' }, { k: 'platforms', l: 'Ad Platforms' }, { k: 'capture', l: 'Lead Capture' }];
const MKT_UI = { archived: false, view: 'calendar' };
const mktOrigin = () => location.origin + '/m/';

PAGES.marketing = (parts, q) => {
  if (parts[0] === 'campaign') return mktCampaignPage(parts[1]);
  const tl = MKT_TABS(); const tab = parts[0] && tl.find(t => t.k === parts[0]) ? parts[0] : 'overview';
  const body = { overview: mktOverview, campaigns: mktCampaigns, spend: mktSpendTab, links: mktLinks, content: mktContent, audiences: mktAudiences, capture: mktCapturePage, platforms: mktPlatforms }[tab]();
  const cs = DB.q('mktCampaigns'); const act = cs.filter(c => c.status === 'active').length;
  const acts = !mktW() ? '' : { overview: `<button class="btn primary" data-act="mk.new">${icon('plus', 'sm')} New campaign</button>`, campaigns: `<button class="btn primary" data-act="mk.new">${icon('plus', 'sm')} New campaign</button>`,
    spend: mktCan('spend') ? `<button class="btn" data-act="mk.import">${icon('upload', 'sm')} Import spend</button><button class="btn primary" data-act="mk.spend">${icon('plus', 'sm')} Record spend</button>` : '', links: `<button class="btn primary" data-act="mk.link">${icon('plus', 'sm')} New tracking link</button>`,
    content: `<button class="btn primary" data-act="mk.content">${icon('plus', 'sm')} Plan content</button>`, platforms: mktCan('spend') ? `<button class="btn" data-act="mk.plat.add">${icon('plus', 'sm')} Add figures</button>` : '', capture: mktCan('create') ? `<button class="btn primary" data-act="mk.cap.test">${icon('send', 'sm')} Send a test lead</button>` : '', audiences: `${mktCan('broadcast') ? `<button class="btn" data-act="mk.bc">${icon('send', 'sm')} New broadcast</button>` : ''}<button class="btn primary" data-act="mk.aud">${icon('plus', 'sm')} New audience</button>` }[tab] || '';
  return sgPage('mkt pg-sales-mkt-' + tab, pageHead({ title: 'Marketing', sub: `${cs.length} campaign${cs.length === 1 ? '' : 's'} · ${act} running now`, acts }) + tabs('marketing', tl, tab) + body);
};

/* ---------- Overview ---------- */
function mktOverview() {
  const o = DB.q('mktOverview')[0];
  if (!o) return card('Marketing', `<p class="muted">Nothing to show yet. Create the first campaign to start tracking leads, spend and sales.</p>${mktW() ? `<p><button class="btn primary" data-act="mk.new">${icon('plus', 'sm')} New campaign</button></p>` : ''}`, { ic: 'target' });
  const t = o.totals;
  const tiles = sgTiles([
    { ic: 'users', title: 'Leads from campaigns', value: t.leads, sub: (t.clicks ? t.clicks + ' link clicks · ' : '') + t.inspections_done + ' inspections done' },
    { cls: 'lime', ic: 'trophy', title: 'Sales and revenue', value: mkShort(t.revenue_kobo), sub: t.sales + ' sale' + (t.sales === 1 ? '' : 's') + ' · ' + mkShort(t.collected_kobo) + ' collected' + (t.conversion_pct != null ? ' · ' + t.conversion_pct + '% of leads bought' : '') },
    { cls: 'dark', ic: 'trend', title: 'Return on spend', value: t.roas != null ? t.roas + '×' : '—', sub: mkShort(t.spend_kobo) + ' spent' + (t.cost_per_lead_kobo != null ? ' · ' + mkShort(t.cost_per_lead_kobo) + ' a lead' : '') }]);
  const months = o.trend.map(m => m.month);
  const monthLbl = m => new Date(m + '-15').toLocaleDateString('en-GB', { month: 'short' });
  const trend = card('Leads and revenue by month', `<div class="grid g2"><div><div class="small muted" style="margin-bottom:6px">Leads</div>${lineChart(o.trend.map(m => m.leads), { labels: months.map(monthLbl), color: 'var(--forest)', h: 130 })}</div><div><div class="small muted" style="margin-bottom:6px">Revenue (₦ million)</div>${lineChart(o.trend.map(m => Math.round(naira(m.revenue_kobo) / 1e4) / 100), { labels: months.map(monthLbl), color: '#7a9a2e', fmt: v => v + 'M', h: 130 })}</div></div>`, { ic: 'trend' });
  const chan = card('Where the money goes', o.by_channel.length ? hbars(o.by_channel.map(c => ({ l: c.channel, v: naira(c.spend_kobo) })), v => moneyShort(v)) : emptyState('No spend recorded yet.', 'coins'), { ic: 'coins' });
  const fun = card('Where campaign leads stand', sgRows(o.funnel.map(f => ({ l: f.name, v: f.n })), { empty: 'No leads from campaigns yet.', ic: 'users' }), { ic: 'layers' });
  const src = card('Lead sources', sgRows(o.by_source.map(s => ({ l: capWords(s.source), v: s.leads, sub: s.won + ' won' })), { empty: 'No leads from campaigns yet.', ic: 'users' }), { ic: 'pie' });
  const top = card('Campaigns doing the most', o.top_campaigns.length ? `<div class="stack" style="gap:6px">${o.top_campaigns.map(c => lrow({ ic: 'target', title: esc(c.name), sub: esc(c.code) + ' · ' + c.metrics.leads + ' leads · ' + c.metrics.sales + ' sales', right: mkShort(c.metrics.revenue_kobo), href: '#/marketing/campaign/' + c.id })).join('')}</div>` : emptyState('No campaigns yet.', 'target'), { ic: 'trophy' });
  const next = card('Coming up in the next 14 days', o.upcoming_content.length ? `<div class="stack" style="gap:6px">${o.upcoming_content.map(c => lrow({ ic: 'calendar', title: esc(c.title), sub: esc(MKT_CTYPES[c.type] || c.type) + (c.channel ? ' · ' + esc(c.channel) : '') + (c.campaign_name ? ' · ' + esc(c.campaign_name) : ''), right: fmtDate(String(c.scheduled_for).slice(0, 10)) })).join('')}</div>` : emptyState('Nothing scheduled. Plan content in the Content Calendar.', 'calendar'), { ic: 'calendar', acts: `<a class="btn sm" href="#/marketing/content">Open calendar</a>` });
  const rec = o.recruitment.length ? card('Realtor recruitment campaigns', `<div class="stack" style="gap:6px">${o.recruitment.map(r => lrow({ ic: 'share', title: esc(r.name), sub: (r.kind === 'brand' ? 'Triconna brand' : 'Consultant') + ' · ' + r.recruits + ' realtor' + (r.recruits === 1 ? '' : 's') + ' recruited', right: mkShort(r.spend_kobo) + ' of ' + mkShort(r.budget_kobo) })).join('')}</div>`, { ic: 'share', acts: `<a class="btn sm" href="#/realtors/sources">Open in TARP</a>` }) : '';
  const gap = o.unattributed_leads_90d ? sgBanner('warn', `<b>${o.unattributed_leads_90d} lead${o.unattributed_leads_90d === 1 ? '' : 's'}</b> from the last 90 days ${o.unattributed_leads_90d === 1 ? 'is' : 'are'} not tied to a campaign, so their sales cannot be credited. Use a tracking link or a campaign code on the form, or set the campaign on the lead.`, `<a class="btn sm" href="#/crm/leads">Open leads</a>`) : '';
  const pair = (x, y) => y ? `<div class="grid g2" style="margin-bottom:16px">${x}${y}</div>` : `<div style="margin-bottom:16px">${x}</div>`;
  return gap + tiles + `<div style="height:16px"></div><div style="margin-bottom:16px">${trend}</div>` + pair(chan, src) + pair(fun, top) + pair(next, rec);
}

/* ---------- Campaigns ---------- */
function mktCampaigns() {
  const live = DB.q('mktCampaigns'); const rows = MKT_UI.archived ? DB.q('mktArchived') : live;
  const seg = sgFilter('mktcamps', 'status', Object.entries(MKT_STATUS).map(([k, v]) => [k, v[0], live.filter(c => c.status === k).length]), 'All');
  const arch = `<button class="btn sm" data-act="mk.archived">${MKT_UI.archived ? 'Show current campaigns' : 'Show archived'}</button>`;
  return sgBar(seg, arch) + fxTable({ id: 'mktcamps', title: MKT_UI.archived ? 'Archived campaigns' : 'Campaigns', rows: () => rows.map(c => ({ ...c, start: c.start_date ? String(c.start_date).slice(0, 10) : '', end: c.end_date ? String(c.end_date).slice(0, 10) : '' })), ph: 'Search campaigns', sort: { k: 'start', dir: -1 },
    empty: MKT_UI.archived ? 'No archived campaigns.' : 'No campaigns yet. Create the first one.', onRow: c => { location.hash = '#/marketing/campaign/' + c.id; },
    filters: [{ k: 'status', l: 'Status', o: Object.entries(MKT_STATUS).map(([k, v]) => [k, v[0]]), get: c => c.status }, { k: 'objective', l: 'Objective', o: Object.entries(MKT_OBJ), get: c => c.objective }],
    cols: [{ k: 'name', l: 'Campaign', r: c => `<div class="cellmain"><b>${esc(c.name)}</b><span>${esc(c.code)}${c.estate_name ? ' · ' + esc(c.estate_name) : ''}</span></div>`, x: c => c.name + ' ' + c.code },
      { k: 'status', l: 'Status', r: c => mktStatus(c.status), sv: c => c.status },
      { k: 'start', l: 'Starts', r: c => c.start ? fmtDate(c.start) : '<span class="muted">—</span>', sv: c => c.start },
      { k: 'spend', l: 'Spent', r: c => { const p = c.budget_kobo ? Math.min(100, Math.round(c.metrics.spend_kobo / c.budget_kobo * 100)) : 0; return `<div style="min-width:80px">${mkShort(c.metrics.spend_kobo)}${c.budget_kobo ? `<small class="muted"> of ${mkShort(c.budget_kobo)}</small><div class="prog ${c.metrics.spend_kobo > c.budget_kobo ? 'warn' : ''}" style="margin-top:4px"><i style="width:${p}%"></i></div>` : ''}</div>`; }, sv: c => c.metrics.spend_kobo },
      { k: 'leads', l: 'Leads', r: c => c.metrics.leads + (c.goal_leads ? `<small class="muted"> / ${c.goal_leads}</small>` : ''), sv: c => c.metrics.leads },
      { k: 'sales', l: 'Sales', r: c => c.metrics.sales, sv: c => c.metrics.sales },
      { k: 'rev', l: 'Revenue', r: c => `${mkShort(c.metrics.revenue_kobo)}${c.metrics.roas != null ? `<div class="small muted">${c.metrics.roas}× return</div>` : ''}`, sv: c => c.metrics.revenue_kobo }] });
}
ACT['mk.archived'] = () => { MKT_UI.archived = !MKT_UI.archived; render(); };

const MKT_FIELDS = (c = {}) => [{ n: 'name', l: 'Campaign name', req: true, ph: 'e.g. Harvest Estate launch' }, { n: 'objective', l: 'Main goal', t: 'select', o: Object.entries(MKT_OBJ), half: true }, { n: 'status', l: 'Status', t: 'select', o: Object.entries(MKT_STATUS).map(([k, v]) => [k, v[0]]), half: true },
  { n: 'start_date', l: 'Starts', t: 'date', half: true }, { n: 'end_date', l: 'Ends', t: 'date', half: true }, { n: 'budget', l: 'Budget (₦)', t: 'money', half: true }, { n: 'estate_id', l: 'Estate promoted', t: 'select', o: DB.q('estates').map(e => [e.id, e.name]), blank: 'Not tied to one estate', half: true },
  { n: 'goal_leads', l: 'Goal: leads', t: 'number', half: true }, { n: 'goal_sales', l: 'Goal: sales value (₦)', t: 'money', half: true }, { n: 'owner_id', l: 'Owner', t: 'select', o: DB.q('users').map(u => [u.id, u.name]), blank: 'Me', half: true },
  { n: 'landing_url', l: 'Landing page (where the tracking links send people)', ph: 'https://triconna.com/…', hint: 'Used by the campaign\'s tracking links.' }, { n: 'audience', l: 'Who it is for', t: 'textarea', ph: 'e.g. Diaspora buyers in the UK, 30–50' },
  { n: 'description', l: 'Plan and notes', t: 'textarea' }, ...(c.id ? [{ n: 'code', l: 'Campaign code', hint: 'Leads carry this code. Changing it does not affect leads already tied to the campaign.' }] : [])];
const mktBody = v => ({ name: v.name, objective: v.objective || 'leads', status: v.status || 'draft', start_date: v.start_date || undefined, end_date: v.end_date || undefined, budget_kobo: v.budget ? kobo(v.budget) : 0, goal_leads: v.goal_leads || undefined, goal_sales_kobo: v.goal_sales ? kobo(v.goal_sales) : undefined,
  estate_id: v.estate_id || undefined, owner_id: v.owner_id || undefined, landing_url: v.landing_url || undefined, audience: v.audience || undefined, description: v.description || undefined });
ACT['mk.new'] = () => openForm({ title: 'New campaign', wide: true, fields: MKT_FIELDS(), vals: { objective: 'leads', status: 'draft' }, draft: 'mkt-new', submit: 'Create campaign',
  onSubmit: v => apiAct(() => API.post('/marketing/campaigns', mktBody(v)), { reload: ['mktCampaigns', 'mktOverview'], ok: r => 'Campaign created. Its code is ' + r.code, render: false }).then(r => { if (r) { closeAllOverlays(); location.hash = '#/marketing/campaign/' + r.id; } return false; }) });

/* ---------- Budget & spend ---------- */
function mktSpendTab() {
  const rows = DB.q('mktSpend').map(s => ({ ...s, amt: naira(s.amount_kobo), day: String(s.spend_date).slice(0, 10) }));
  const mo = today().slice(0, 7); const prev = (() => { const d = new Date(); d.setDate(1); d.setMonth(d.getMonth() - 1); return d.toISOString().slice(0, 7); })();
  const thisM = sum(rows.filter(r => r.day.startsWith(mo)), r => r.amt), lastM = sum(rows.filter(r => r.day.startsWith(prev)), r => r.amt);
  const camps = DB.q('mktCampaigns'); const budget = sum(camps.filter(c => ['active', 'planned', 'paused'].includes(c.status)), c => naira(c.budget_kobo)); const spentLive = sum(camps.filter(c => ['active', 'planned', 'paused'].includes(c.status)), c => naira(c.metrics.spend_kobo));
  const chans = uniq(rows.map(r => r.channel)).map(ch => ({ l: ch, v: sum(rows.filter(r => r.channel === ch), r => r.amt) })).sort(by(x => x.v, -1));
  const tiles = sgTiles([{ ic: 'coins', title: 'Spent this month', value: mkShort(Math.round(thisM * 100)), sub: lastM ? 'Last month ' + moneyShort(lastM) : 'Nothing spent last month' },
    { cls: 'lime', ic: 'wallet', title: 'Budget still free', value: moneyShort(Math.max(0, budget - spentLive)), sub: 'On ' + camps.filter(c => ['active', 'planned', 'paused'].includes(c.status)).length + ' running or planned campaigns' },
    { cls: 'dark', ic: 'pie', title: 'Channels used', value: chans.length, sub: chans[0] ? 'Most on ' + chans[0].l : 'No spend yet' }]);
  const over = camps.filter(c => c.budget_kobo > 0 && c.metrics.spend_kobo > c.budget_kobo);
  return tiles + (over.length ? fxNoteMk('warn', `<b>${over.map(c => esc(c.name)).join(', ')}</b> ${over.length === 1 ? 'has' : 'have'} spent more than the budget set.`) : '') + `<div style="margin-top:16px">${fxTable({ id: 'mktspend', title: 'Spend entries', rows: () => rows, ph: 'Search spend', sort: { k: 'day', dir: -1 }, empty: 'No spend recorded yet.',
    onRow: s => mktCan('spend') && ACT['mk.spend.edit']({ dataset: { id: s.id } }),
    filters: [{ k: 'campaign_name', l: 'Campaign', o: uniq(rows.map(r => r.campaign_name)), get: r => r.campaign_name }, { k: 'channel', l: 'Channel', o: uniq(rows.map(r => r.channel)), get: r => r.channel }],
    cols: [{ k: 'day', l: 'Date', r: r => fmtDate(r.day), sv: r => r.day }, { k: 'campaign_name', l: 'Campaign', r: r => `<div class="cellmain"><b>${esc(r.campaign_name)}</b><span>${esc(r.campaign_code)}</span></div>`, x: r => r.campaign_name + ' ' + r.campaign_code }, { k: 'channel', l: 'Channel', r: r => esc(r.channel) },
      { k: 'description', l: 'Details', r: r => { const t = [r.vendor, r.description, r.reference].filter(Boolean).map(esc).join(' · '); return t || '<span class="muted">—</span>'; }, x: r => [r.vendor, r.description, r.reference].filter(Boolean).join(' ') }, { k: 'amt', l: 'Amount', r: r => money(r.amt), sv: r => r.amt }] })}</div>`;
}
const fxNoteMk = (ic, html) => `<div class="sg-banner"><span class="ci">${icon(ic)}</span><div class="bt">${html}</div></div>`;
const MKT_SPEND_FIELDS = () => [{ n: 'campaign_id', l: 'Campaign', t: 'select', req: true, o: mktPick() }, { n: 'spend_date', l: 'Date', t: 'date', req: true, half: true }, { n: 'amount', l: 'Amount (₦)', t: 'money', req: true, half: true }, { n: 'channel', l: 'Channel', t: 'select', req: true, o: MKT_CHANNELS, half: true }, { n: 'vendor', l: 'Paid to', half: true, ph: 'Agency, platform or supplier' },
  { n: 'description', l: 'What it was for' }, { n: 'reference', l: 'Invoice, receipt or requisition number' }];
ACT['mk.spend'] = el => openForm({ title: 'Record spend', fields: MKT_SPEND_FIELDS(), vals: { spend_date: today(), campaign_id: el && el.dataset && el.dataset.c || '' }, submit: 'Save',
  onSubmit: v => apiAct(() => API.post('/marketing/spend', { campaign_id: v.campaign_id, spend_date: v.spend_date, channel: v.channel, vendor: v.vendor || undefined, description: v.description || undefined, amount_kobo: kobo(v.amount), reference: v.reference || undefined }), { reload: ['mktSpend', 'mktCampaigns', 'mktOverview', 'mktDetail'], ok: 'Spend recorded' }) });
ACT['mk.spend.edit'] = el => { const s = DB.q('mktSpend').find(x => x.id === el.dataset.id) || (mktDetail(MKT_ID)?.spend || []).find(x => x.id === el.dataset.id); if (!s) return;
  openForm({ title: 'Spend entry', fields: MKT_SPEND_FIELDS().map(f => f.n === 'campaign_id' ? { ...f, ro: true } : f), vals: { campaign_id: s.campaign_id, spend_date: String(s.spend_date).slice(0, 10), amount: naira(s.amount_kobo), channel: s.channel, vendor: s.vendor || '', description: s.description || '', reference: s.reference || '' }, submit: 'Save', extra: mktCan('spend') ? `<button class="btn danger" type="button" data-act="mk.spend.del" data-id="${s.id}">Delete</button>` : '',
    onSubmit: v => apiAct(() => API.patch('/marketing/spend/' + s.id, { spend_date: v.spend_date, channel: v.channel, vendor: v.vendor || null, description: v.description || null, amount_kobo: kobo(v.amount), reference: v.reference || null }), { reload: ['mktSpend', 'mktCampaigns', 'mktOverview', 'mktDetail'], ok: 'Spend updated' }) }); };
ACT['mk.spend.del'] = el => confirmDlg('Delete this spend entry? The campaign\'s cost figures change.', () => apiAct(() => API.del('/marketing/spend/' + el.dataset.id), { reload: ['mktSpend', 'mktCampaigns', 'mktOverview', 'mktDetail'], ok: 'Spend entry deleted' }).then(r => { if (r) closeAllOverlays(); }), { title: 'Delete spend', yes: 'Delete', danger: true });
ACT['mk.import'] = () => importDialog({ title: 'Import spend from CSV', cols: ['campaign', 'date', 'channel', 'vendor', 'description', 'amount', 'reference'], example: 'HARV-NOV26,2026-11-03,Instagram,Meta,Boosted reel,150000,INV-221',
  validate: r => { const c = DB.q('mktCampaigns').find(x => x.code.toLowerCase() === String(r.campaign || '').trim().toLowerCase() || x.name.toLowerCase() === String(r.campaign || '').trim().toLowerCase()); if (!c) return { err: 'Unknown campaign "' + (r.campaign || '') + '"' }; if (!(Number(String(r.amount || '').replace(/[,\s₦]/g, '')) > 0)) return { err: 'The amount must be above zero' }; return { rec: r }; },
  commit: async recs => { const q = x => '"' + String(x == null ? '' : x).replace(/"/g, '""') + '"'; const cols = ['campaign', 'date', 'channel', 'vendor', 'description', 'amount', 'reference']; const csv = cols.join(',') + '\n' + recs.map(r => cols.map(k => q(r[k])).join(',')).join('\n');
    const r = await API.post('/marketing/spend/import', { csv }); DB.invalidate(['mktSpend', 'mktCampaigns', 'mktOverview']); render(); return r.added + ' of ' + r.total + ' rows added' + (r.failed.length ? '. Left out: ' + r.failed.slice(0, 3).map(f => 'row ' + f.row + ' (' + f.error + ')').join('; ') : ''); } });

/* ---------- Tracking links ---------- */
function mktLinks() {
  const rows = DB.q('mktLinks').map(k => ({ ...k, url: mktOrigin() + k.code, conv: k.clicks ? mktPct(k.leads, k.clicks) : null }));
  const clicks = sum(rows, r => r.clicks), leads = sum(rows, r => r.leads);
  const tiles = sgTiles([{ ic: 'link', title: 'Active links', value: rows.filter(r => r.active).length, sub: rows.length + ' made in total' }, { cls: 'lime', ic: 'eye', title: 'Clicks', value: clicks, sub: 'People who opened a link' }, { cls: 'dark', ic: 'users', title: 'Leads from links', value: leads, sub: clicks ? mktPct(leads, clicks) + '% of clicks became a lead' : 'No clicks yet' }]);
  return sgBanner('link', 'Each link counts the people who open it and carries the campaign to the website form, so the lead, the inspection and the sale are credited to the right campaign. Put one link on each ad, post or message.') + tiles + `<div style="height:16px"></div>` +
    fxTable({ id: 'mktlinks', title: 'Tracking links', rows: () => rows, ph: 'Search links', sort: { k: 'clicks', dir: -1 }, empty: 'No tracking links yet.', onRow: k => ACT['mk.link.view']({ dataset: { id: k.id } }),
      filters: [{ k: 'campaign_name', l: 'Campaign', o: uniq(rows.map(r => r.campaign_name)), get: r => r.campaign_name }, { k: 'channel', l: 'Channel', o: uniq(rows.map(r => r.channel)), get: r => r.channel }],
      cols: [{ k: 'name', l: 'Link', r: k => `<div class="row" style="gap:10px;flex-wrap:nowrap">${rltQr(k.url, 44)}<div class="cellmain"><b>${esc(k.name)}</b><span>${esc(k.channel)} · ${esc(k.campaign_code)}</span></div></div>`, x: k => k.name + ' ' + k.channel + ' ' + k.campaign_name },
        { k: 'url', l: 'Short link', r: k => `<code class="small">/m/${esc(k.code)}</code>`, x: k => k.url }, { k: 'clicks', l: 'Clicks', r: k => k.clicks, sv: k => k.clicks }, { k: 'leads', l: 'Leads', r: k => k.leads, sv: k => k.leads },
        { k: 'active', l: 'Status', r: k => spill(k.active ? 'On' : 'Off', k.active ? 'ok' : 'mute'), sv: k => k.active ? 1 : 0 },
        { k: 'a', l: '', r: k => `<button class="btn sm" data-act="copy" data-t="${esc(k.url)}">${icon('copy', 'sm')} Copy</button>`, x: () => '' }] });
}
ACT['mk.link'] = el => { const c = el && el.dataset && el.dataset.c || '';
  openForm({ title: 'New tracking link', fields: [{ n: 'campaign_id', l: 'Campaign', t: 'select', req: true, o: mktPick() }, { n: 'name', l: 'Name', req: true, ph: 'e.g. Instagram bio link' }, { n: 'channel', l: 'Channel', t: 'select', req: true, o: MKT_CHANNELS, half: true }, { n: 'utm_medium', l: 'Type of placement', half: true, ph: 'e.g. paid, organic, bio, story' },
    { n: 'destination_url', l: 'Send people to', ph: 'Leave blank to use the campaign\'s landing page', hint: 'A full address starting with https://' }, { n: 'utm_content', l: 'Which ad or post', ph: 'Optional, e.g. reel-3' }], vals: { campaign_id: c }, submit: 'Create link',
    onSubmit: v => apiAct(() => API.post('/marketing/links', { campaign_id: v.campaign_id, name: v.name, channel: v.channel, destination_url: v.destination_url || undefined, utm_medium: v.utm_medium || undefined, utm_content: v.utm_content || undefined }), { reload: ['mktLinks', 'mktCampaigns', 'mktDetail'], ok: 'Link created' }) }); };
ACT['mk.link.view'] = el => { const k = DB.q('mktLinks').find(x => x.id === el.dataset.id) || (mktDetail(MKT_ID)?.links || []).find(x => x.id === el.dataset.id); if (!k) return; const url = mktOrigin() + k.code;
  openModal({ title: esc(k.name), live: false, body: `<div class="stack" style="align-items:center;gap:14px">${rltQr(url, 220)}<div class="sg-url small" style="word-break:break-all;text-align:center">${esc(url)}</div>${kv([['Goes to', esc(k.destination_url)], ['Clicks', k.clicks], ['Leads', k.leads ?? 0], ['Status', k.active ? 'On' : 'Switched off']])}</div>`,
    foot: `<button class="btn" data-act="copy" data-t="${esc(url)}">${icon('copy', 'sm')} Copy link</button>${mktCan('edit') ? `<button class="btn" data-act="mk.link.toggle" data-id="${k.id}" data-on="${k.active ? 1 : 0}">${k.active ? 'Switch off' : 'Switch on'}</button>` : ''}${mktCan('delete') && !k.leads ? `<button class="btn danger" data-act="mk.link.del" data-id="${k.id}">Delete</button>` : ''}<button class="btn primary" data-act="ov.close">Close</button>` }); };
ACT['mk.link.toggle'] = el => apiAct(() => API.patch('/marketing/links/' + el.dataset.id, { active: el.dataset.on !== '1' }), { reload: ['mktLinks', 'mktDetail'], ok: 'Link updated' }).then(() => closeAllOverlays());
ACT['mk.link.del'] = el => confirmDlg('Delete this tracking link? Printed or posted copies will stop working.', () => apiAct(() => API.del('/marketing/links/' + el.dataset.id), { reload: ['mktLinks', 'mktDetail'], ok: 'Link deleted' }).then(() => closeAllOverlays()), { title: 'Delete link', yes: 'Delete', danger: true });

/* ---------- Content calendar ---------- */
function mktContent() {
  const rows = DB.q('mktContent').map(c => ({ ...c, day: c.scheduled_for ? String(c.scheduled_for).slice(0, 10) : '' })); const t = today(); const wk = addDays(t, 7);
  const tiles = sgTiles([{ ic: 'calendar', title: 'Due this week', value: rows.filter(r => r.day && r.day >= t && r.day <= wk && !['published', 'cancelled'].includes(r.status)).length, sub: 'Scheduled in the next 7 days' }, { cls: 'lime', ic: 'warn', title: 'Overdue', value: rows.filter(r => r.day && r.day < t && !['published', 'cancelled'].includes(r.status)).length, sub: 'Past their date and not published' }, { cls: 'dark', ic: 'check', title: 'Published', value: rows.filter(r => r.status === 'published').length, sub: rows.filter(r => r.status === 'idea').length + ' ideas waiting' }]);
  const view = sgBar(`<div class="seg" role="tablist"><button type="button" data-act="mk.view" data-v="calendar" class="${MKT_UI.view === 'calendar' ? 'on' : ''}">${icon('calendar', 'sm')} Calendar</button><button type="button" data-act="mk.view" data-v="list" class="${MKT_UI.view === 'list' ? 'on' : ''}">${icon('list', 'sm')} List</button></div>`, mktCan('create') ? `<span class="small muted">Click a day to see what is planned and to add something to it.</span>` : '');
  if (MKT_UI.view === 'calendar') {
    const tone = r => r.status === 'published' ? 'done' : r.day < t ? 'late' : '';
    const ev = rows.filter(r => r.day && r.status !== 'cancelled').map(r => ({ d: r.day, t: r.title, title: r.title, sub: [MKT_CTYPES[r.type] || r.type, r.channel, r.campaign_name, MKT_CSTATUS[r.status][0]].filter(Boolean).join(' · '), cls: tone(r), act: 'mk.content.edit', id: r.id }));
    const loose = rows.filter(r => !r.day && !['published', 'cancelled'].includes(r.status));
    const cal = card('Content calendar', calendarHtml('mktcal', ev, { add: { act: 'mk.content', label: 'Plan content for this day', can: mktCan('create') } }), { ic: 'calendar' });
    const side = card('Not scheduled yet', loose.length ? `<div class="stack" style="gap:6px">${loose.slice(0, 12).map(r => lrow({ ic: 'file', title: esc(r.title), sub: esc(MKT_CTYPES[r.type] || r.type) + (r.channel ? ' · ' + esc(r.channel) : ''), right: spill(MKT_CSTATUS[r.status][0], MKT_CSTATUS[r.status][1]), act: 'mk.content.edit', data: `data-id="${r.id}"` })).join('')}</div>` : emptyState('Everything has a date.', 'check'), { ic: 'inbox' });
    return tiles + view + `<div class="grid g21 wk-cal" style="align-items:start;margin-top:12px">${cal}${side}</div>`;
  }
  const seg = sgFilter('mktcontent', 'status', Object.entries(MKT_CSTATUS).map(([k, v]) => [k, v[0], rows.filter(r => r.status === k).length]), 'All');
  return tiles + view + sgBar(seg) + fxTable({ id: 'mktcontent', title: 'Content', rows: () => rows, ph: 'Search content', sort: { k: 'day', dir: 1 }, empty: 'Nothing planned yet.', onRow: r => ACT['mk.content.edit']({ dataset: { id: r.id } }),
    filters: [{ k: 'status', l: 'Status', o: Object.entries(MKT_CSTATUS).map(([k, v]) => [k, v[0]]), get: r => r.status }, { k: 'type', l: 'Type', o: Object.entries(MKT_CTYPES), get: r => r.type }, { k: 'campaign_name', l: 'Campaign', o: uniq(rows.map(r => r.campaign_name).filter(Boolean)), get: r => r.campaign_name }],
    cols: [{ k: 'day', l: 'Date', r: r => r.day ? fmtDate(r.day) + (r.day < t && !['published', 'cancelled'].includes(r.status) ? ' <span class="pill bad nodot">Late</span>' : '') : '<span class="muted">Unscheduled</span>', sv: r => r.day || '9999' },
      { k: 'title', l: 'Content', r: r => `<div class="cellmain"><b>${esc(r.title)}</b><span>${esc(MKT_CTYPES[r.type] || r.type)}${r.channel ? ' · ' + esc(r.channel) : ''}</span></div>`, x: r => r.title + ' ' + (r.channel || '') },
      { k: 'campaign_name', l: 'Campaign', r: r => r.campaign_name ? `<a href="#/marketing/campaign/${r.campaign_id}">${esc(r.campaign_name)}</a>` : '<span class="muted">—</span>', sv: r => r.campaign_name || '' },
      { k: 'owner_name', l: 'Owner', r: r => esc(r.owner_name || '') || '<span class="muted">—</span>' }, { k: 'status', l: 'Status', r: r => spill(MKT_CSTATUS[r.status][0], MKT_CSTATUS[r.status][1]), sv: r => r.status }] });
}
ACT['mk.view'] = el => { MKT_UI.view = el.dataset.v; render(); };
const MKT_CONTENT_FIELDS = () => [{ n: 'title', l: 'Title', req: true, ph: 'e.g. Harvest Estate walkthrough reel' }, { n: 'type', l: 'Type', t: 'select', o: Object.entries(MKT_CTYPES), half: true }, { n: 'channel', l: 'Channel', t: 'select', o: MKT_CHANNELS, blank: 'Not set', half: true },
  { n: 'campaign_id', l: 'Campaign', t: 'select', o: mktPick(), blank: 'Not part of a campaign', half: true }, { n: 'status', l: 'Status', t: 'select', o: Object.entries(MKT_CSTATUS).map(([k, v]) => [k, v[0]]), half: true }, { n: 'scheduled_for', l: 'Date', t: 'date', half: true },
  { n: 'owner_id', l: 'Owner', t: 'select', o: DB.q('users').map(u => [u.id, u.name]), blank: 'Me', half: true }, { n: 'url', l: 'Link to the post or file', ph: 'https://…' }, { n: 'body', l: 'Copy or script', t: 'textarea' }, { n: 'notes', l: 'Notes', t: 'textarea' }];
const mktContentBody = v => ({ title: v.title, type: v.type || 'post', channel: v.channel || null, campaign_id: v.campaign_id || null, status: v.status || 'idea', scheduled_for: v.scheduled_for || null, owner_id: v.owner_id || undefined, url: v.url || null, body: v.body || null, notes: v.notes || null });
ACT['mk.content'] = el => { closeAllOverlays(); return openForm({ title: 'Plan content', wide: true, fields: MKT_CONTENT_FIELDS(), vals: { type: 'post', status: 'idea', campaign_id: el && el.dataset && el.dataset.c || '', scheduled_for: el && el.dataset && el.dataset.date || '' }, submit: 'Save',
  onSubmit: v => apiAct(() => { const b = mktContentBody(v); Object.keys(b).forEach(k => b[k] === null && delete b[k]); return API.post('/marketing/content', b); }, { reload: ['mktContent', 'mktOverview', 'mktDetail'], ok: 'Content planned' }) }); };
ACT['mk.content.edit'] = el => { const c = DB.q('mktContent').find(x => x.id === el.dataset.id) || (mktDetail(MKT_ID)?.content || []).find(x => x.id === el.dataset.id); if (!c) return;
  openForm({ title: 'Content', wide: true, fields: MKT_CONTENT_FIELDS(), vals: { ...c, scheduled_for: c.scheduled_for ? String(c.scheduled_for).slice(0, 10) : '', campaign_id: c.campaign_id || '', channel: c.channel || '', url: c.url || '', body: c.body || '', notes: c.notes || '' }, submit: 'Save', extra: `<button class="btn danger" type="button" data-act="mk.content.del" data-id="${c.id}">Delete</button>`,
    onSubmit: v => apiAct(() => API.patch('/marketing/content/' + c.id, mktContentBody(v)), { reload: ['mktContent', 'mktOverview', 'mktDetail'], ok: 'Content updated' }) }); };
ACT['mk.content.del'] = el => confirmDlg('Delete this content item?', () => apiAct(() => API.del('/marketing/content/' + el.dataset.id), { reload: ['mktContent', 'mktOverview', 'mktDetail'], ok: 'Deleted' }).then(() => closeAllOverlays()), { title: 'Delete content', yes: 'Delete', danger: true });

/* ---------- Audiences and broadcasts ---------- */
function mktAudiences() {
  const auds = DB.q('mktAudiences'), bcs = DB.q('mktBroadcasts');
  const a = fxTable({ id: 'mktauds', title: 'Saved audiences', rows: () => auds, ph: 'Search audiences', sort: { k: 'name', dir: 1 }, empty: 'No audiences yet. Save a group of leads or clients to message them.', onRow: x => ACT['mk.aud.edit']({ dataset: { id: x.id } }),
    cols: [{ k: 'name', l: 'Audience', r: x => `<div class="cellmain"><b>${esc(x.name)}</b><span>${x.kind === 'leads' ? 'Leads' : 'Clients'}</span></div>`, x: x => x.name }, { k: 'size', l: 'People', r: x => x.size, sv: x => x.size, cls: 'num' }, { k: 'with_email', l: 'With email', r: x => x.with_email, sv: x => x.with_email, cls: 'num' }, { k: 'with_phone', l: 'With phone', r: x => x.with_phone, sv: x => x.with_phone, cls: 'num' },
      { k: 'a', l: '', r: x => mktCan('broadcast') ? `<button class="btn sm" data-act="mk.bc" data-a="${x.id}">${icon('send', 'sm')} Message</button>` : '', x: () => '' }] });
  const b = fxTable({ id: 'mktbcs', title: 'Broadcasts', rows: () => bcs, ph: 'Search broadcasts', sort: { k: 'created_at', dir: -1 }, empty: 'No broadcasts yet.', onRow: x => ACT['mk.bc.view']({ dataset: { id: x.id } }),
    cols: [{ k: 'name', l: 'Broadcast', r: x => `<div class="cellmain"><b>${esc(x.name)}</b><span>${x.channel === 'sms' ? 'SMS' : 'Email'}${x.campaign_name ? ' · ' + esc(x.campaign_name) : ''}</span></div>`, x: x => x.name }, { k: 'audience_name', l: 'Audience', r: x => esc(x.audience_name || '—') },
      { k: 'status', l: 'Status', r: x => spill(x.status === 'sent' ? 'Sent' : 'Draft', x.status === 'sent' ? 'ok' : 'mute'), sv: x => x.status }, { k: 'queued', l: 'Messages queued', r: x => x.status === 'sent' ? x.queued + ' of ' + x.recipients : '—', sv: x => x.queued, cls: 'num' }, { k: 'created_at', l: 'Made', r: x => fmtDT(Date.parse(x.sent_at || x.created_at)), sv: x => x.created_at }] });
  return sgBanner('mail', 'Messages go through the same sending queue as every other Tri-OP email and SMS, so a person who has opted out or has no address is skipped. Use {{name}} for the first name and {{campaign}} for the campaign name.') + `<div style="height:16px"></div>${a}<div style="height:16px"></div>${b}`;
}
async function mktAudienceFields() {
  await (typeof loadStages === 'function' ? loadStages() : null);
  const stages = (typeof CRM_STAGES !== 'undefined' ? CRM_STAGES : []).map(s => [s.key, s.name]); const seen = new Set(); const sources = (typeof LEAD_SRC !== 'undefined' ? LEAD_SRC : []).filter(s => !seen.has(s[1]) && seen.add(s[1])).map(s => [s[0], s[1]]);
  const L = v => (v.kind || 'leads') === 'leads', C = v => v.kind === 'clients';
  return [{ n: 'stages', l: 'Lead stage', t: 'multi', o: stages, show: L }, { n: 'sources', l: 'Lead source', t: 'multi', o: sources, show: L }, { n: 'campaign_ids', l: 'From these campaigns', t: 'multi', o: DB.q('mktCampaigns').map(c => [c.id, c.name]), show: L }, { n: 'interest', l: 'Interested in (estate name)', show: L },
    { n: 'estate_ids', l: 'Bought in these estates', t: 'multi', o: DB.q('estates').map(e => [e.id, e.name]), show: C }, { n: 'balance', l: 'Balance', t: 'select', o: [['yes', 'Still owing'], ['no', 'Fully paid']], blank: 'Either', show: C },
    { n: 'created_from', l: 'Created from', t: 'date', half: true }, { n: 'created_to', l: 'Until', t: 'date', half: true }];
}
const mktFilters = (kind, v) => { const f = {}; const arr = x => Array.isArray(x) && x.length; if (kind === 'clients') { if (arr(v.estate_ids)) f.estate_ids = v.estate_ids; if (v.balance) f.with_balance = v.balance === 'yes'; } else { ['stages', 'sources', 'campaign_ids'].forEach(k => { if (arr(v[k])) f[k] = v[k]; }); if (v.interest) f.interest = v.interest; } if (v.created_from) f.created_from = v.created_from; if (v.created_to) f.created_to = v.created_to; return f; };
const mktFiltersIn = (kind, f) => ({ ...f, balance: f.with_balance === true ? 'yes' : f.with_balance === false ? 'no' : '' });
async function mktAudienceForm(a) {
  const kind = a ? a.kind : 'leads'; const fields = await mktAudienceFields();
  const pre = a ? mktFiltersIn(kind, a.filters || {}) : {};
  const ex = a ? `<button class="btn danger" type="button" data-act="mk.aud.del" data-id="${a.id}">Delete</button>` : '';
  openForm({ title: a ? 'Audience' : 'New audience', wide: true, fields: [{ n: 'name', l: 'Name', req: true, ph: 'e.g. Harvest leads who have not booked' }, ...(a ? [] : [{ n: 'kind', l: 'Who', t: 'select', o: [['leads', 'Leads'], ['clients', 'Clients']], reform: true }]), { t: 'sep', n: 's', l: 'Filters (leave blank for everyone)' }, ...fields,
    { t: 'html', n: 'pv', html: '<div class="small muted" id="mkpv">Press “Count people” to see how many match.</div>' }], vals: { name: a ? a.name : '', kind, ...pre }, submit: 'Save audience', extra: ex + `<button class="btn" type="button" data-act="mk.aud.count" data-kind="${kind}">Count people</button>`,
    onSubmit: v => { const k = a ? a.kind : (v.kind || 'leads'); const body = { name: v.name, filters: mktFilters(k, v) };
      return apiAct(() => a ? API.put('/marketing/audiences/' + a.id, body) : API.post('/marketing/audiences', { ...body, kind: k }), { reload: ['mktAudiences'], ok: 'Audience saved' }); } });
}
ACT['mk.aud'] = () => mktAudienceForm(null);
ACT['mk.aud.edit'] = el => { const a = DB.q('mktAudiences').find(x => x.id === el.dataset.id); if (a) mktAudienceForm(a); };
ACT['mk.aud.count'] = async el => { const form = document.querySelector('#ovform'); if (!form) return; const v = {}; new FormData(form).forEach((val, k) => { v[k] = k in v ? [].concat(v[k], val) : val; });
  ['stages', 'sources', 'campaign_ids', 'estate_ids'].forEach(k => { const m = form.querySelector(`[data-multi="${k}"]`); if (m) v[k] = [...m.querySelectorAll('input:checked')].map(i => i.value); });
  const kind = v.kind || el.dataset.kind; const out = document.getElementById('mkpv'); try { const r = await API.post('/marketing/audiences/preview', { kind, filters: mktFilters(kind, v) }); if (out) out.innerHTML = `<b>${r.size}</b> match · ${r.with_email} with an email · ${r.with_phone} with a phone number${r.sample.length ? '<br>For example: ' + r.sample.slice(0, 4).map(s => esc(s.name)).join(', ') : ''}`; } catch (e) { toast(e.message, 'bad'); } };
ACT['mk.aud.del'] = el => confirmDlg('Delete this audience? Broadcasts already sent are kept.', () => apiAct(() => API.del('/marketing/audiences/' + el.dataset.id), { reload: ['mktAudiences'], ok: 'Audience deleted' }).then(() => closeAllOverlays()), { title: 'Delete audience', yes: 'Delete', danger: true });
ACT['mk.bc'] = el => { const auds = DB.q('mktAudiences'); if (!auds.length) return toast('Save an audience first, then message it.', 'warn');
  openForm({ title: 'New broadcast', wide: true, fields: [{ n: 'name', l: 'Name (only you see this)', req: true }, { n: 'audience_id', l: 'Send to', t: 'select', req: true, o: auds.map(a => [a.id, a.name + ' · ' + a.size + ' people']), half: true }, { n: 'channel', l: 'By', t: 'select', req: true, o: [['email', 'Email'], ['sms', 'SMS']], reform: true, half: true },
    { n: 'campaign_id', l: 'Campaign', t: 'select', o: mktPick(), blank: 'Not part of a campaign' }, { n: 'subject', l: 'Subject', show: v => v.channel !== 'sms' }, { n: 'body', l: 'Message', t: 'textarea', req: true, hint: 'Use {{name}} for the first name and {{campaign}} for the campaign name.' }], vals: { channel: 'email', audience_id: el && el.dataset && el.dataset.a || '' }, submit: 'Save as draft',
    onSubmit: v => apiAct(() => API.post('/marketing/broadcasts', { name: v.name, audience_id: v.audience_id, channel: v.channel, campaign_id: v.campaign_id || undefined, subject: v.channel === 'email' ? v.subject || undefined : undefined, body: v.body }), { reload: ['mktBroadcasts'], ok: 'Saved. Open it to send.' }) }); };
ACT['mk.bc.view'] = el => { const b = DB.q('mktBroadcasts').find(x => x.id === el.dataset.id); if (!b) return;
  openModal({ title: esc(b.name), live: false, body: kv([['By', b.channel === 'sms' ? 'SMS' : 'Email'], ['Audience', esc(b.audience_name || '—')], ['Campaign', esc(b.campaign_name || '—')], ['Status', b.status === 'sent' ? 'Sent ' + fmtDT(Date.parse(b.sent_at)) : 'Draft'], ...(b.status === 'sent' ? [['Messages queued', b.queued + ' of ' + b.recipients + (b.skipped ? ' (' + b.skipped + ' had no ' + (b.channel === 'sms' ? 'phone number' : 'email') + ')' : '')]] : [])]),
    foot: `${b.status !== 'sent' && mktCan('broadcast') ? `<button class="btn danger" data-act="mk.bc.del" data-id="${b.id}">Delete</button><button class="btn primary" data-act="mk.bc.send" data-id="${b.id}">${icon('send', 'sm')} Send now</button>` : ''}<button class="btn" data-act="ov.close">Close</button>` }); };
ACT['mk.bc.send'] = el => { const b = DB.q('mktBroadcasts').find(x => x.id === el.dataset.id); if (!b) return; confirmDlg(`Send <b>${esc(b.name)}</b> to everyone in ${esc(b.audience_name || 'the audience')} who has ${b.channel === 'sms' ? 'a phone number' : 'an email address'}? This cannot be undone.`, () => apiAct(() => API.post('/marketing/broadcasts/' + b.id + '/send', {}), { reload: ['mktBroadcasts'], ok: r => r.queued + ' message' + (r.queued === 1 ? '' : 's') + ' queued to send' }).then(() => closeAllOverlays()), { title: 'Send broadcast', yes: 'Send' }); };
ACT['mk.bc.del'] = el => confirmDlg('Delete this draft?', () => apiAct(() => API.del('/marketing/broadcasts/' + el.dataset.id), { reload: ['mktBroadcasts'], ok: 'Draft deleted' }).then(() => closeAllOverlays()), { title: 'Delete draft', yes: 'Delete', danger: true });

/* ---------- Lead capture: the address landing pages and forms send leads to ---------- */
const mkCapUrl = (c) => location.origin + c.path;
const mkSnippet = (url, camp) => `<script>
  // One id per visitor, kept for the visit, so every step of the form updates the same lead.
  var TRIOP_URL = "${url}";
  var TRIOP_ID = sessionStorage.getItem("triopLead") || (crypto.randomUUID ? crypto.randomUUID() : String(Date.now()) + Math.random());
  sessionStorage.setItem("triopLead", TRIOP_ID);
  function sendLead(fields) {            // call it after each step of the form, with what you know so far
    var q = new URLSearchParams(location.search);
    var lead = Object.assign({ id: TRIOP_ID, campaign: ${JSON.stringify(camp || 'CAMPAIGN-CODE')}, source: q.get("utm_source") || "" }, fields);
    return fetch(TRIOP_URL, { method: "POST", body: JSON.stringify(lead) });   // plain text body: no CORS set-up needed
  }
  // sendLead({ estate: "Heritage Residence", name: "Ada Obi", phone: "08031234567", lives: "Nigeria" });
  // sendLead({ pay: "Instalments", ready: "Within 3 months", time: "Evenings", score: 5, tier: "WARM", completed: "Yes" });
</script>`;
function mktCapturePage() {
  const c = DB.q('mktCapture')[0];
  if (!c) return card('Lead capture', '<p class="muted">Your role cannot open lead capture.</p>', { ic: 'inbox' });
  const url = mkCapUrl(c);
  const tiles = sgTiles([{ ic: 'inbox', title: 'Leads from forms', value: c.counts.total, sub: 'Sent in by landing pages' }, { cls: 'lime', ic: 'check', title: 'Finished the form', value: c.counts.completed, sub: c.counts.total ? mktPct(c.counts.completed, c.counts.total) + '% of them' : 'None yet' }, { cls: 'dark', ic: 'bell', title: 'HOT leads', value: c.counts.hot, sub: 'The sales team is alerted the moment a lead turns HOT' }]);
  const how = card('Send leads to Tri-OP instead of Google Sheets', `<p class="muted">Send a <b>POST</b> to this address with the lead as JSON in the body. Send it as plain text (do not set a JSON content type), so the browser needs no CORS set-up. The same <code>id</code> sent again updates that lead, so the four steps of a form make one lead.</p>
    <div class="fld" style="margin-top:10px"><label>Address</label><div class="sg-url small" style="word-break:break-all">${esc(url)}</div></div>
    <div class="row wrap" style="margin:10px 0"><button class="btn sm" data-act="copy" data-t="${esc(url)}">${icon('copy', 'sm')} Copy address</button>${mktCan('edit') ? `<button class="btn sm danger" data-act="mk.cap.rotate">${icon('key', 'sm')} Make a new address</button>` : ''}</div>
    <p class="small muted">Anyone with this address can send leads, so keep it to your landing pages. If it leaks, make a new one: the old one stops working at once and you paste the new one into your pages.</p>`, { ic: 'link' });
  const fields = card('What to send', `<div class="twrap"><table class="tbl"><thead><tr><th>Field</th><th>What it is</th></tr></thead><tbody>${[['id', 'Required. Your own unique id for the lead. Send the same id on every step.'], ['estate, name, phone', 'The estate they asked about and who they are. Phone numbers like 0803… are fixed to +234… automatically.'], ['lives', 'Nigeria or Abroad'], ['pay, ready, time', 'Their answers: how they plan to pay, when they are ready, the best time to call'], ['score, tier', 'Score 0 to 6. Tier HOT, WARM, COLD or Incomplete. Tier HOT alerts the sales team.'], ['source, campaign', 'Where the click came from (facebook, instagram…) and the campaign code or name, which ties the lead to a campaign here'], ['completed', 'Yes or No'], ['status', 'Optional. A pipeline stage. A new lead starts as New.']].map(([k, v]) => `<tr><td><code>${esc(k)}</code></td><td>${esc(v)}</td></tr>`).join('')}</tbody></table></div>`, { ic: 'list' });
  const code = card('Paste this in the landing page', `<pre class="vwr-text" style="max-height:300px">${esc(mkSnippet(url))}</pre><div class="row wrap" style="margin-top:10px"><button class="btn sm" data-act="copy" data-t="${esc(mkSnippet(url))}">${icon('copy', 'sm')} Copy the code</button></div><p class="small muted" style="margin-top:8px">Each campaign page has the same code with its own campaign code filled in.</p>`, { ic: 'file' });
  const recent = fxTable({ id: 'mkcap', title: 'Latest leads from forms', rows: () => c.recent.map(r => ({ ...r, ts: Date.parse(r.last_activity_at) })), ps: 8, sort: { k: 'ts', dir: -1 }, empty: 'Nothing has arrived yet. Send a test lead to try it.', onRow: r => { location.hash = '#/crm/leads?l=' + r.id; },
    cols: [{ k: 'name', l: 'Lead', r: r => `<div class="cellmain"><b>${esc(r.name)}</b><span>${esc(r.phone || 'No phone yet')}</span></div>`, x: r => r.name + ' ' + (r.phone || '') },
      { k: 'tier', l: 'Score', r: r => (r.tier ? tierPill(r.tier) : '<span class="muted">—</span>') + (r.score != null ? ' <small class="muted">' + r.score + '/6</small>' : ''), sv: r => r.score ?? -1 },
      { k: 'campaign_name', l: 'Campaign', r: r => esc(r.campaign_name || r.campaign || '') || '<span class="muted">—</span>' }, { k: 'source', l: 'Source', r: r => esc(capWords(r.source || '')) },
      { k: 'intake', l: 'Form', r: r => spill(r.intake && r.intake.completed === 'Yes' ? 'Finished' : 'Started', r.intake && r.intake.completed === 'Yes' ? 'ok' : 'mute') }, { k: 'ts', l: 'Last step', r: r => fmtDT(r.ts), sv: r => r.ts }] }, { ic: 'inbox', pill: mktCan('create') ? `<button class="btn sm" data-act="mk.cap.clear">Remove test leads</button>` : '' });
  return tiles + `<div style="height:16px"></div><div class="grid g2" style="margin-bottom:16px;align-items:start">${how}${fields}</div><div style="margin-bottom:16px">${code}</div>${recent}`;
}
ACT['mk.cap.test'] = () => apiAct(() => API.post('/marketing/capture/test', {}), { reload: ['mktCapture'], ok: 'A test lead was sent through the address. It is in the table below and in Sales, Leads.' });
ACT['mk.cap.clear'] = () => apiAct(() => API.post('/marketing/capture/clear-tests', {}), { reload: ['mktCapture'], ok: r => r.removed + ' test lead' + (r.removed === 1 ? '' : 's') + ' removed' });
ACT['mk.cap.rotate'] = () => confirmDlg('Make a new address? The current one stops working straight away, so every landing page using it must be given the new one.', () => apiAct(() => API.post('/marketing/capture/rotate', {}), { reload: ['mktCapture'], ok: 'New address made. Copy it into your pages.' }), { title: 'New address', yes: 'Make a new address', danger: true });
