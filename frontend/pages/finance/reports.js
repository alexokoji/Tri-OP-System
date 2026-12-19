'use strict';
/* ----- FIN-10 reports ----- */
const FIN_RPT = { months: 8 };
function finReports() {
  const days = []; for (let i = 13; i >= 0; i--) days.push(addDays(today(), -i)); const dc = days.map(d => sum(DB.q('payments').filter(p => p.status === 'confirmed' && p.date === d), p => p.amount));
  const months = Stat.months(FIN_RPT.months); const inc = months.map(m => pnl(m + '-01', m + '-31').income);
  const age = Stat.aging(); const cp = DB.q('commissions').filter(c => ['approved'].includes(c.status)); const rec = Stat.receivables(); const over = sum(age);
  const prev = inc.length > 1 ? inc[inc.length - 2] : 0; const cur = inc.length ? inc[inc.length - 1] : 0; const delta = prev ? Math.round((cur - prev) / prev * 100) : null;
  const tiles = `<div class="grid g4 fx-tiles">${tile({ cls: 'lime', ic: 'trend', title: 'Income this month', value: moneyShort(cur), delta: inc.length > 1 ? deltaLine(cur, prev) : '', sub: 'Ledger income' })}${tile({ ic: 'coins', title: 'Collected, last 14 days', value: moneyShort(sum(dc)), delta: deltaLine(sum(dc), sum(Array.from({ length: 14 }, (_, i) => addDays(today(), -(14 + i))).map(d => sum(DB.q('payments').filter(p => p.status === 'confirmed' && p.date === d), p => p.amount))), { vs: 'vs previous 14 days' }), sub: 'Confirmed client payments' })}${tile({ ic: 'scale', title: 'Receivable', value: moneyShort(rec), sub: rec ? pct(over, rec) + '% of it is overdue' : 'Nothing outstanding', caps: { v: rec - over, max: rec || 1 } })}${tile({ cls: 'dark', ic: 'wallet', title: 'Commissions payable', value: moneyShort(sum(cp, c => c.amount)), sub: cp.length + ' approved, awaiting payout' })}</div>`;
  const range = `<div class="fx-bar"><div class="fx-seg">${fxSeg([{ k: '4', l: 'Last 4 months' }, { k: '8', l: 'Last 8 months' }, { k: '12', l: 'Last 12 months' }], String(FIN_RPT.months), 'rpt.range')}</div></div>`;
  const exMonthly = exportBtn('Monthly income', [{ l: 'Month', x: r => r.m }, { l: 'Income', x: r => r.v }], () => months.map((m, i) => ({ m, v: inc[i] })));
  const exDaily = exportBtn('Daily collections', [{ l: 'Date', x: r => r.d }, { l: 'Collected', x: r => r.v }], () => days.map((d, i) => ({ d, v: dc[i] })));
  const byPayee = Object.entries(cp.reduce((m, c) => { const k = commissionPayee(c); m[k] = (m[k] || 0) + c.amount; return m; }, {})).sort(by(x => x[1], -1)).slice(0, 6);
  return tiles + range + card('Monthly income (ledger)', pillBars({ labels: months.map(m => monthLabel(m).split(' ')[0]), a: inc, fmt: moneyShort, cur: months.length - 1, hl: months.length - 1 }), { ic: 'trend', acts: exMonthly }) +
    `<div class="grid g2 fx-pair">${card('Daily collections (last 14 days)', pillBars({ labels: days.map(d => d.slice(8)), a: dc, fmt: moneyShort, cur: 13 }), { ic: 'coins', acts: exDaily })}${card('Receivables by age', `<div class="stat fx-stat"><b>${money(rec)}</b><span>Total outstanding on active sales</span></div>${hbars(['0–30', '31–60', '61–90', '90+'].map((l, i) => ({ l: l + ' days overdue', v: age[i], warn: i > 1 })), moneyShort)}`, { ic: 'scale' })}</div>` +
    card('Commissions payable', byPayee.length ? byPayee.map(([l, v]) => lrow({ av: l, title: esc(l), sub: 'Approved commissions awaiting payout', right: money(v) })).join('') : emptyState('No approved commissions are waiting for payout.', 'check'), { ic: 'wallet', acts: fxCount(cp.length, 'commission', 'commissions') });
}
ACT['rpt.range'] = el => { FIN_RPT.months = +el.dataset.k; refresh(); };
