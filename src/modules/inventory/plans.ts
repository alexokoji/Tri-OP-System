/** Payment-plan arithmetic (FIN-01). Amounts are integer kobo. Instalments round down to a whole ₦100; the last one takes the remainder. */
export interface PlanTerms { months: number; deposit_pct: number; uplift_pct: number }
export interface ScheduleRow { due_date: string; amount_kobo: number; label: string }

const NAIRA = 100;                 // kobo per naira
const STEP = 100 * NAIRA;          // instalments are rounded down to ₦100

/** The price the client pays under a plan: the list price plus the plan's uplift, to the whole naira. */
export function planTotal(listKobo: number, uplift_pct: number): number {
  return Math.round((listKobo * (1 + (Number(uplift_pct) || 0) / 100)) / NAIRA) * NAIRA;
}

export function addMonths(date: string, n: number): string {
  const d = new Date(date + 'T00:00:00Z');
  const day = d.getUTCDate();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + n);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(day, last));
  return d.toISOString().slice(0, 10);
}

/** Splits an amount over `months` monthly instalments starting one month after `start`. Rounded down to ₦100, the last takes the rest. */
export function spread(amountKobo: number, months: number, start: string): { due_date: string; amount_kobo: number }[] {
  const each = Math.floor(amountKobo / months / STEP) * STEP;
  const out: { due_date: string; amount_kobo: number }[] = [];
  for (let i = 1; i <= months; i++) out.push({ due_date: addMonths(start, i), amount_kobo: i === months ? amountKobo - each * (months - 1) : each });
  return out.filter((r) => r.amount_kobo > 0);
}

/**
 * The schedule for a sale under a plan: a deposit due on the start date, then equal monthly instalments.
 * Mirrors the screen's preview; the total always adds up to `totalKobo`.
 */
export function buildSchedule(totalKobo: number, plan: PlanTerms, start: string, depositKobo?: number): ScheduleRow[] {
  if (!plan.months) return [{ due_date: start, amount_kobo: totalKobo, label: 'Outright payment' }];
  // a deposit fixed in advance (the estate's share of the list price, already paid before the plan was chosen) replaces the plan's own percentage
  const dep = depositKobo !== undefined ? Math.min(Math.max(0, depositKobo), totalKobo) : Math.round((totalKobo * (Number(plan.deposit_pct) || 0)) / 100 / NAIRA) * NAIRA;
  const rows: ScheduleRow[] = [];
  if (dep > 0) rows.push({ due_date: start, amount_kobo: dep, label: 'Initial deposit' });
  const rest = totalKobo - dep;
  spread(rest, plan.months, start).forEach((r, i) => rows.push({ ...r, label: `Instalment ${i + 1} of ${plan.months}` }));
  return rows;
}
