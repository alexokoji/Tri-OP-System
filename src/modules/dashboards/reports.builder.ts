import { DbService } from '../../db/db.service';
import { FinanceService } from '../finance/finance.service';

export const REPORT_KINDS: Record<string, { label: string; about: string; needs: [string, string] }> = {
  collections_daily: { label: 'Daily collections summary', about: 'Payments confirmed today and this month, payments waiting for confirmation, overdue installments.', needs: ['finance', 'view'] },
  sales_summary: { label: 'Sales summary', about: 'Sales and new leads this month, the pipeline by stage and reservations about to expire.', needs: ['crm', 'view'] },
  receivables_aging: { label: 'Receivables aging', about: 'Outstanding installments by how late they are.', needs: ['finance', 'view'] },
  inventory_status: { label: 'Inventory status', about: 'Plots by status for each estate.', needs: ['inventory', 'view'] },
  support_summary: { label: 'Customer support summary', about: 'Open and breached tickets.', needs: ['cx', 'view'] },
  executive_summary: { label: 'Executive summary', about: 'Collections, sales, receivables, inventory, tickets and pending approvals in one email.', needs: ['dashboards', 'executive'] },
};

export const naira = (kobo: number | string | null | undefined) => '₦' + Math.round(Number(kobo ?? 0) / 100).toLocaleString('en-NG');
const line = (label: string, value: string | number) => `${label}: ${value}`;

/** Start of the company's current day and month, as UTC instants, for a company that is `offsetMin` minutes ahead of UTC. */
function windows(offsetMin: number, now = new Date()) {
  const local = new Date(now.getTime() + offsetMin * 60_000);
  const y = local.getUTCFullYear(), m = local.getUTCMonth(), d = local.getUTCDate();
  const toUtc = (yy: number, mm: number, dd: number) => new Date(Date.UTC(yy, mm, dd) - offsetMin * 60_000);
  return { dayStart: toUtc(y, m, d), monthStart: toUtc(y, m, 1), todayLocal: `${y}-${String(m + 1).padStart(2, '0')}-${String(d).padStart(2, '0')}`, label: local.toISOString().slice(0, 10) };
}

/** Builds the text of a scheduled report from the company's data (it reads at company scope, like the executive dashboard). */
export class ReportBuilder {
  constructor(private db: DbService, private finance: FinanceService) {}

  async build(key: string): Promise<{ subject: string; body: string; summary: string }> {
    const co = await this.db.one(`SELECT name, settings FROM companies WHERE id = $1`, [this.db.companyId]);
    const w = windows(Number((co?.settings as any)?.utc_offset_minutes ?? 60));
    const sections: string[] = [];
    const sum: string[] = [];
    const add = async (fn: (w: ReturnType<typeof windows>) => Promise<{ text: string; summary?: string }>) => { const r = await fn(w); sections.push(r.text); if (r.summary) sum.push(r.summary); };
    const label = REPORT_KINDS[key]?.label ?? key;
    switch (key) {
      case 'collections_daily': await add(this.collections.bind(this)); break;
      case 'sales_summary': await add(this.sales.bind(this)); break;
      case 'receivables_aging': await add(this.receivables.bind(this)); break;
      case 'inventory_status': await add(this.inventory.bind(this)); break;
      case 'support_summary': await add(this.support.bind(this)); break;
      case 'executive_summary':
        for (const f of [this.collections, this.sales, this.receivables, this.inventory, this.support, this.approvals]) await add(f.bind(this));
        break;
      default: throw new Error(`Unknown report ${key}`);
    }
    return { subject: `${label} · ${w.label}`, body: `${label} for ${co?.name ?? 'your company'}, ${w.label}.\n\n${sections.join('\n\n')}`, summary: sum.join(' · ') };
  }

  private async collections(w: ReturnType<typeof windows>) {
    const one = (sql: string, p: any[] = []) => this.db.one<any>(sql, p);
    const [today, month, pending, overdue, top] = await Promise.all([
      one(`SELECT count(*)::int AS n, coalesce(sum(amount_kobo),0)::bigint AS t FROM client_payments WHERE status = 'confirmed' AND confirmed_at >= $1`, [w.dayStart]),
      one(`SELECT count(*)::int AS n, coalesce(sum(amount_kobo),0)::bigint AS t FROM client_payments WHERE status = 'confirmed' AND confirmed_at >= $1`, [w.monthStart]),
      one(`SELECT count(*)::int AS n, coalesce(sum(amount_kobo),0)::bigint AS t FROM client_payments WHERE status = 'pending'`),
      one(`SELECT count(*)::int AS n, coalesce(sum(i.amount_kobo - i.paid_kobo),0)::bigint AS t FROM sale_installments i JOIN sales s ON s.id = i.sale_id WHERE i.paid_kobo < i.amount_kobo AND i.due_date < $1::date AND s.status = 'active'`, [w.todayLocal]),
      this.db.rows<any>(`SELECT s.sale_no, c.name, p.amount_kobo FROM client_payments p JOIN sales s ON s.id = p.sale_id JOIN clients c ON c.id = s.client_id WHERE p.status = 'confirmed' AND p.confirmed_at >= $1 ORDER BY p.amount_kobo DESC LIMIT 5`, [w.dayStart]),
    ]);
    const lines = ['COLLECTIONS',
      line('Confirmed today', `${naira(today.t)} from ${today.n} payment${today.n === 1 ? '' : 's'}`),
      line('Confirmed this month', `${naira(month.t)} from ${month.n} payment${month.n === 1 ? '' : 's'}`),
      line('Waiting for confirmation', `${naira(pending.t)} (${pending.n})`),
      line('Overdue installments', `${naira(overdue.t)} across ${overdue.n} installment${overdue.n === 1 ? '' : 's'}`)];
    if (top.length) lines.push('Largest payments today:', ...top.map((t: any) => `  ${t.sale_no} ${t.name}: ${naira(t.amount_kobo)}`));
    return { text: lines.join('\n'), summary: `${naira(today.t)} collected today` };
  }

  private async sales(w: ReturnType<typeof windows>) {
    const [sales, leads, stages, expiring] = await Promise.all([
      this.db.one<any>(`SELECT count(*)::int AS n, coalesce(sum(price_kobo),0)::bigint AS t FROM sales WHERE created_at >= $1 AND status <> 'cancelled'`, [w.monthStart]),
      this.db.one<any>(`SELECT count(*)::int AS n FROM leads WHERE deleted_at IS NULL AND created_at >= $1`, [w.monthStart]),
      this.db.rows<any>(`SELECT s.name, count(l.id)::int AS n FROM pipeline_stages s LEFT JOIN leads l ON l.stage_key = s.key AND l.deleted_at IS NULL GROUP BY s.id ORDER BY s.position`),
      this.db.one<any>(`SELECT count(*)::int AS n FROM reservations WHERE status = 'active' AND expires_at < now() + interval '48 hours'`),
    ]);
    return {
      text: ['SALES', line('Sales this month', `${sales.n} worth ${naira(sales.t)}`), line('New leads this month', leads.n), 'Pipeline:', ...stages.map((s: any) => `  ${s.name}: ${s.n}`), line('Reservations expiring within 48 hours', expiring.n)].join('\n'),
      summary: `${sales.n} sales this month`,
    };
  }

  private async receivables() {
    const a = await this.finance.aging();
    const names: Record<string, string> = { current: 'Not yet due', '0_30': '1 to 30 days late', '31_60': '31 to 60 days late', '61_90': '61 to 90 days late', '90_plus': 'Over 90 days late' };
    return { text: ['RECEIVABLES', ...Object.entries(a.buckets).map(([k, b]) => `  ${names[k]}: ${naira(b.total_kobo)} (${b.count})`), line('Overdue in total', naira(a.overdue_total_kobo))].join('\n'), summary: `${naira(a.overdue_total_kobo)} overdue` };
  }

  private async inventory() {
    const rows = await this.db.rows<any>(
      `SELECT e.name, count(p.id) FILTER (WHERE p.status = 'available')::int AS available, count(p.id) FILTER (WHERE p.status = 'reserved')::int AS reserved,
              count(p.id) FILTER (WHERE p.status = 'allocated')::int AS allocated, count(p.id) FILTER (WHERE p.status IN ('fully_paid','documented'))::int AS paid
         FROM estates e LEFT JOIN plots p ON p.estate_id = e.id GROUP BY e.id ORDER BY e.name`);
    const total = rows.reduce((s: number, r: any) => s + r.available, 0);
    return { text: ['INVENTORY', ...rows.map((r: any) => `  ${r.name}: ${r.available} available, ${r.reserved} reserved, ${r.allocated} allocated, ${r.paid} fully paid or documented`)].join('\n'), summary: `${total} plots available` };
  }

  private async support() {
    const t = await this.db.one<any>(`SELECT count(*) FILTER (WHERE status IN ('open','in_progress','waiting_client'))::int AS open, count(*) FILTER (WHERE status IN ('open','in_progress') AND (breached_first_response OR breached_resolution))::int AS breached FROM tickets`);
    return { text: ['CUSTOMER SUPPORT', line('Open tickets', t.open), line('Past their service target', t.breached)].join('\n'), summary: `${t.open} open tickets` };
  }

  private async approvals() {
    const t = await this.db.one<any>(`SELECT count(*)::int AS n, coalesce(sum(amount_kobo),0)::bigint AS t FROM approval_requests WHERE status = 'pending'`);
    return { text: ['APPROVALS', line('Waiting for a decision', `${t.n}${t.n ? ` worth ${naira(t.t)}` : ''}`)].join('\n'), summary: `${t.n} approvals pending` };
  }
}

/** Next send time (UTC) after `from` for a schedule, with the clock set in the company's local time. */
export function nextRunAt(s: { frequency: string; send_time: string; weekday?: number | null; day_of_month?: number | null }, from: Date, offsetMin: number): Date {
  const [hh, mm] = s.send_time.split(':').map(Number);
  const local = new Date(from.getTime() + offsetMin * 60_000);
  for (let add = 0; add < 62; add++) {
    const day = new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() + add));
    const cand = new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate(), hh, mm) - offsetMin * 60_000);
    if (cand <= from) continue;
    const wd = day.getUTCDay();
    if (s.frequency === 'weekdays' && (wd === 0 || wd === 6)) continue;
    if (s.frequency === 'weekly' && wd !== (s.weekday ?? 1)) continue;
    if (s.frequency === 'monthly' && day.getUTCDate() !== (s.day_of_month ?? 1)) continue;
    return cand;
  }
  return new Date(from.getTime() + 86_400_000);
}
