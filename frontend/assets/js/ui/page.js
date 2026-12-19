'use strict';
/* ---------- page furniture ---------- */
/* Centred title with a summary line. The action buttons (acts) are moved next to the tabs by placeHeader() in the router when the page has tabs. */
const amp = t => String(t).replace(/\u0001and\s+/g, ' & ').replace(/\u0001/g, ' ').replace(/ and /g, ' & ');
/* Title Case for page titles and menu labels: every word starts with a capital letter (words already in capitals, such as CRM or HR, are left as they are). Tags are not touched. */
const tc = t => String(t).split(/(<[^>]*>)/).map(x => x[0] === '<' ? x : x.replace(/(^|[\s(/])([a-z])/g, (m, a, b) => a + b.toUpperCase())).join('');
function pageHead({ title, sub, acts = '' }) { return `<div class="pagehead"><h1>${tc(amp(title))}</h1>${sub ? `<div class="sub">${sub}</div>` : ''}<div class="acts">${acts}</div></div>`; }
function tabs(base, items, cur) { return `<nav class="tabs" aria-label="Sections">${items.map(t => `<a href="#/${base}/${t.k}" class="${t.k === cur ? 'on' : ''}">${esc(tc(amp(t.l)))}${t.n ? `<span class="n">${t.n}</span>` : ''}</a>`).join('')}</nav>`; }
/* Picks a header icon from the card's title when the page did not choose one. */
const TITLE_ICONS = [[/password|security|two-factor|sign-in|session|login|lock/, 'lock'], [/notif|alert|reminder/, 'bell'], [/approv|decision|sign-off/, 'shield'], [/audit|log\b|trail|history|activity|event/, 'list'], [/payment|revenue|money|invoice|receipt|commission|budget|finance|cash|bank|price|cost|expense|ledger|payable|receivable|tax|collection|outstanding/, 'coins'], [/sale|pipeline|conversion|target|kpi|goal|lead/, 'target'], [/trend|performance|growth|chart|analytic|report|summary|overview|forecast|insight/, 'trend'], [/project|task|milestone|work|checklist|todo|workload/, 'clipboard'], [/property|estate|plot|inventory|land|title|inspection|site/, 'estate'], [/document|file|letter|template|contract|attachment|form/, 'file'], [/calendar|schedule|date|leave|attendance|holiday|week|month|deadline/, 'calendar'], [/\btime\b|clock|hour|sla\b|overdue|pending|waiting|due/, 'clock'], [/message|chat|comment|conversation|email|mail|sms|whatsapp|outbox/, 'chat'], [/integration|connect|webhook|api\b|sync|link/, 'link'], [/setting|config|preference|rule|polic|numbering|lookup|organi[sz]ation|structure|department|role|permission|administration|admin/, 'settings'], [/support|ticket|help|complain|customer experience|cx\b/, 'headset'], [/learn|course|training|quiz|assessment|reading/, 'cap'], [/employ|hr\b|payroll|salary|appraisal|staff|team|people|person|member|user|account|profile|client|customer|realtor|associate/, 'users'], [/backup|health|system|server|status|data|export|import/, 'layers']];
function iconFor(title) { const t = String(title || '').replace(/<[^>]*>/g, ' ').toLowerCase(); const m = TITLE_ICONS.find(([re]) => re.test(t)); return m ? m[1] : 'layers'; }
function card(title, body, { ic, acts = '', cls = '' } = {}) { return `<section class="card ${cls}">${title ? `<div class="ch"><span class="ci">${icon(ic || iconFor(title))}</span><h3>${title}</h3><span class="sp"></span>${acts}</div>` : ''}${body}</section>`; }
function tile({ cls = '', ic, title, value, unit = '', pc, caps, sub, href, menu, delta }) {
  const n = 8; const on = caps ? Math.round(Math.min(1, caps.v / (caps.max || 1)) * n) : 0;
  return `<div class="tile ${cls}">${href ? `<a class="full" href="${href}" aria-label="${esc(title)}"></a>` : ''}<div class="th"><span class="ci">${icon(ic || 'grid')}</span><span>${esc(title)}</span>${pc != null ? `<span class="pc">${pc}%${ring(pc, 18)}</span>` : ''}</div><div class="big">${value}${unit ? `<small>${unit}</small>` : ''}</div>${delta || ''}${caps ? `<div class="caps">${Array.from({ length: n }, (_, i) => `<i class="${i < on ? '' : 'off'}"></i>`).join('')}</div>` : ''}${sub ? `<div class="tsub small muted">${sub}</div>` : ''}</div>`;
}
/* "▲ +24% vs last month": how a figure moved against the period before it. `lower` marks figures where down is the good direction. */
function deltaLine(now, prev, { vs = 'vs last month', lower = false } = {}) {
  now = Number(now) || 0; prev = Number(prev) || 0;
  if (!prev && !now) return `<div class="delta flat"><i>–</i>No change ${esc(vs)}</div>`;
  if (!prev) return `<div class="delta ${lower ? 'bad' : 'good'}"><i>▲</i>New, none ${/^vs [A-Z]/.test(vs) ? 'in ' : ''}${esc(vs.replace(/^vs /, ''))}</div>`;
  const p = Math.round((now - prev) / prev * 100);
  if (!p) return `<div class="delta flat"><i>–</i>No change ${esc(vs)}</div>`;
  const up = p > 0, good = up !== lower, txt = Math.abs(p) > 999 ? '999%+' : Math.abs(p) + '%';
  return `<div class="delta ${good ? 'good' : 'bad'}"><i>${up ? '▲' : '▼'}</i>${up ? '+' : '−'}${txt} ${esc(vs)}</div>`;
}
/* "How many were added this month, against last month": list of things, f gives each one's date (text or milliseconds). */
function monthDelta(list, f, { lower = false, by } = {}) {
  const k = x => { const v = f(x); return v ? monthKey(typeof v === 'number' ? isoDate(new Date(v)) : v) : ''; };
  const m0 = monthKey(today()), m1 = monthKey(addMonths(today(), -1));
  const tot = m => by ? sum(list.filter(x => k(x) === m), by) : list.filter(x => k(x) === m).length;
  return deltaLine(tot(m0), tot(m1), { lower });
}
function ring(p, s = 44, col = 'var(--forest)') { const r = (s - 6) / 2, c = 2 * Math.PI * r; return `<svg class="ring" width="${s}" height="${s}" viewBox="0 0 ${s} ${s}" style="transform:rotate(-90deg)"><circle cx="${s / 2}" cy="${s / 2}" r="${r}" fill="none" stroke="#E4E8E4" stroke-width="3"/><circle cx="${s / 2}" cy="${s / 2}" r="${r}" fill="none" stroke="${col}" stroke-width="3" stroke-linecap="round" stroke-dasharray="${c * Math.min(1, p / 100)} ${c}"/></svg>`; }
/* A proper line-and-area chart with a value axis, grid, month labels and hover points. Series a is the "target/due/total" line,
   series b (optional) is the "achieved/collected/paid" line. Months listed in `ghost` have not happened yet (dashed, no b value). */
function pillBars({ labels, a, b, max, cur, ghost = [], fmt = v => v, hl }) {
  const n = labels.length; if (!n) return emptyState('Nothing to show yet', 'trend');
  const m = max || Math.max(...a, ...(b || []), 1) * 1.1, ticks = 4;
  const X = i => (i + 0.5) / n * 100, Y = v => 100 - Math.min(Math.max(v / m, 0), 1) * 100;
  const live = idx => idx.filter(k => !ghost.includes(k));
  const path = (vals, idx) => { const P = idx.map(k => [X(k), Y(vals[k] || 0)]); if (!P.length) return ''; let d = `M${P[0][0].toFixed(2)} ${P[0][1].toFixed(2)}`;
    for (let k = 1; k < P.length; k++) { const [x0, y0] = P[k - 1], [x1, y1] = P[k], cx = (x0 + x1) / 2; d += ` C${cx.toFixed(2)} ${y0.toFixed(2)} ${cx.toFixed(2)} ${y1.toFixed(2)} ${x1.toFixed(2)} ${y1.toFixed(2)}`; } return [d, P]; };
  const all = labels.map((_, k) => k), past = live(all);
  const gid = 'lc' + Math.random().toString(36).slice(2, 7);
  const [da, Pa] = path(a, all) || ['', []]; const [db, Pb] = b ? (path(b, past) || ['', []]) : ['', []];
  const fill = (d, P, id) => P.length ? `<path d="${d} L${P[P.length - 1][0].toFixed(2)} 100 L${P[0][0].toFixed(2)} 100 Z" fill="url(#${id})"/>` : '';
  const grid = Array.from({ length: ticks + 1 }, (_, i) => `<line x1="0" x2="100" y1="${i * 100 / ticks}" y2="${i * 100 / ticks}" class="lc-g"/>`).join('');
  const aLive = b ? '' : `<path d="${da}" class="lc-l lc-main" vector-effect="non-scaling-stroke"/>`;
  const svg = `<svg viewBox="0 0 100 100" preserveAspectRatio="none" role="img"><defs><linearGradient id="${gid}a" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#9DB2A4" stop-opacity=".28"/><stop offset="1" stop-color="#9DB2A4" stop-opacity="0"/></linearGradient><linearGradient id="${gid}b" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#008C38" stop-opacity=".38"/><stop offset="1" stop-color="#008C38" stop-opacity="0"/></linearGradient></defs>${grid}${b ? fill(da, Pa, gid + 'a') + `<path d="${da}" class="lc-l lc-a" vector-effect="non-scaling-stroke"/>` : fill(da, Pa, gid + 'b')}${aLive}${b ? fill(db, Pb, gid + 'b') + `<path d="${db}" class="lc-l lc-main" vector-effect="non-scaling-stroke"/>` : ''}</svg>`;
  const dots = all.map(k => { const isG = ghost.includes(k); const v = b && !isG ? b[k] : a[k]; const hi = (hl === k || cur === k) && !isG;
    return `<span class="lc-d ${isG ? 'ghost' : ''} ${hi ? 'cur' : ''} ${b && !isG ? 'm' : ''}" style="left:${X(k)}%;top:${Y(v || 0)}%;--k:${k}" title="${esc(labels[k])}: ${fmt(a[k])}${b && !isG ? ' / ' + fmt(b[k] || 0) : ''}">${isG ? '' : `<em>${fmt(v || 0)}</em>`}</span>`; }).join('');
  const yax = Array.from({ length: ticks + 1 }, (_, i) => `<span style="top:${i * 100 / ticks}%">${fmt(m * (1 - i / ticks))}</span>`).join('');
  return `<div class="lch"><div class="lc-y">${yax}</div><div class="lc-p">${svg}${dots}</div><div class="lc-x">${labels.map(l => `<span>${esc(l)}</span>`).join('')}</div></div>`;
}
function hbars(items, fmt = v => v) { const m = Math.max(...items.map(i => i.v), 1); return `<div class="hb">${items.map(i => `<div><div class="l"><span>${esc(i.l)}</span><span>${fmt(i.v)}</span></div><div class="prog ${i.warn ? 'warn' : ''}"><i style="width:${i.v / m * 100}%"></i></div></div>`).join('')}</div>`; }
function lineChart(pts, { h = 150, fmt = v => v, color = 'var(--forest)', labels = [] } = {}) {
  if (!pts.length) return emptyState('No data yet', 'trend'); const W = 600, H = h, m = Math.max(...pts, 1), p = 14; const xs = i => p + i * (W - 2 * p) / Math.max(pts.length - 1, 1), ys = v => H - p - v / m * (H - 2 * p - 10);
  const d = pts.map((v, i) => (i ? 'L' : 'M') + xs(i).toFixed(1) + ' ' + ys(v).toFixed(1)).join(' ');
  return `<svg class="line" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none"><path d="${d}" fill="none" stroke="${color}" stroke-width="2.500" stroke-linecap="round" stroke-linejoin="round"/>${pts.map((v, i) => `<circle cx="${xs(i)}" cy="${ys(v)}" r="4" fill="#fff" stroke="${color}" stroke-width="2"><title>${esc(labels[i] || '')} ${fmt(v)}</title></circle>`).join('')}</svg>${labels.length ? `<div class="row small muted" style="justify-content:space-between">${labels.map(l => `<span>${esc(l)}</span>`).join('')}</div>` : ''}`;
}
const progress = (v, max, warn) => `<div class="prog ${warn ? 'warn' : ''}"><i style="width:${Math.min(100, pct(v, max))}%"></i></div>`;

/* Figma list row: a lead (avatar, icon or initials), two lines of text, and something on the right. */
function lrow({ av, ic, lead, tone = '', title, sub = '', right = '', time = '', href, act, data = '', cls = '' }) {
  const ld = av ? avatar(av) : ic ? `<span class="lead ${tone}">${icon(ic)}</span>` : lead ? `<span class="lead ${tone}">${esc(lead)}</span>` : '';
  const attrs = (href ? `href="${href}"` : '') + (act ? ` data-act="${act}" ${data}` : '');
  const tag = href ? 'a' : 'div';
  return `<${tag} class="lrow ${act ? 'clk' : ''} ${cls}" ${attrs}>${ld}<div class="lm"><b>${title}</b>${sub ? `<span>${sub}</span>` : ''}</div>${time ? `<span class="tm">${esc(time)}</span>` : ''}${right ? `<div class="rt">${right}</div>` : ''}</${tag}>`;
}
/* Segmented control. items: [{k, l, n?}]; each becomes a link to base/k, or a button that fires act with data-k. */
function seg(items, cur, { base, act } = {}) {
  return `<div class="seg" role="tablist">${items.map(t => base ? `<a href="#/${base}/${t.k}" class="${t.k === cur ? 'on' : ''}">${esc(tc(amp(t.l)))}${t.n != null ? `<span class="n">${t.n}</span>` : ''}</a>` : `<button type="button" data-act="${act}" data-k="${esc(t.k)}" class="${t.k === cur ? 'on' : ''}">${esc(t.l)}${t.n != null ? `<span class="n">${t.n}</span>` : ''}</button>`).join('')}</div>`;
}

/* A ring split into parts, with the total in the middle and a legend beside it. items: [{l, v, c?}] */
const DONUT_COLORS = ['#008C38', '#8FEB0F', '#003D20', '#F27718', '#CBFFB5', '#5FB67A', '#9AA79F'];
function donutChart(items, { center = '', sub = '', fmt = v => v, size = 150 } = {}) {
  const tot = items.reduce((n, i) => n + (i.v || 0), 0), r = 52, C = 2 * Math.PI * r; let off = 0;
  const arcs = tot ? items.filter(i => i.v > 0).map((i, k) => { const len = i.v / tot * C; const a = `<circle cx="70" cy="70" r="${r}" fill="none" stroke="${i.c || DONUT_COLORS[k % DONUT_COLORS.length]}" stroke-width="16" stroke-dasharray="${Math.max(len - 2, 0.5)} ${C}" stroke-dashoffset="${-off}" transform="rotate(-90 70 70)"/>`; off += len; return a; }).join('') : '';
  return `<div class="donut"><svg viewBox="0 0 140 140" width="${size}" height="${size}" role="img" aria-label="${esc(center)}"><circle cx="70" cy="70" r="${r}" fill="none" stroke="var(--fill-2)" stroke-width="16"/>${arcs}<text x="70" y="68" text-anchor="middle" class="dn-v">${esc(center)}</text><text x="70" y="86" text-anchor="middle" class="dn-s">${esc(sub)}</text></svg>
    <ul class="dn-leg">${items.map((i, k) => `<li><i style="background:${i.c || DONUT_COLORS[k % DONUT_COLORS.length]}"></i><span>${esc(i.l)}</span><b>${fmt(i.v)}</b></li>`).join('')}</ul></div>`;
}
/* A smooth line with a soft fill under it, for a trend over time. */
function areaChart(pts, { labels = [], h = 170, fmt = v => v, color = '#008C38' } = {}) {
  if (!pts.length || pts.every(v => !v)) return emptyState('Nothing to show for these months yet', 'trend');
  const W = 600, H = h, p = 18, m = Math.max(...pts, 1) * 1.1, xs = i => p + i * (W - 2 * p) / Math.max(pts.length - 1, 1), ys = v => H - 26 - v / m * (H - 26 - p);
  const P = pts.map((v, i) => [xs(i), ys(v)]); let d = `M${P[0][0]} ${P[0][1]}`;
  for (let i = 1; i < P.length; i++) { const [x0, y0] = P[i - 1], [x1, y1] = P[i], cx = (x0 + x1) / 2; d += ` C${cx} ${y0} ${cx} ${y1} ${x1} ${y1}`; }
  const id = 'ag' + Math.random().toString(36).slice(2, 7), last = P[P.length - 1];
  return `<div class="area"><svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img"><defs><linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${color}" stop-opacity=".42"/><stop offset="1" stop-color="${color}" stop-opacity="0"/></linearGradient></defs>
    ${[0, 1, 2, 3].map(i => `<line x1="${p}" x2="${W - p}" y1="${p + i * (H - 26 - p) / 3}" y2="${p + i * (H - 26 - p) / 3}" stroke="var(--line)" stroke-dasharray="3 5"/>`).join('')}
    <path d="${d} L${last[0]} ${H - 26} L${P[0][0]} ${H - 26} Z" fill="url(#${id})"/><path d="${d}" fill="none" stroke="${color}" stroke-width="2.6" stroke-linecap="round" vector-effect="non-scaling-stroke"/></svg>
    <div class="ar-x">${labels.map(l => `<span>${esc(l)}</span>`).join('')}</div><div class="ar-last"><b>${fmt(pts[pts.length - 1])}</b><small>latest</small></div></div>`;
}
