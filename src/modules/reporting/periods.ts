export type Cadence = 'weekly' | 'monthly' | 'quarterly' | 'annual' | 'adhoc';
export interface ReportPeriod { key: string; from: string; to: string; label: string }

const iso = (d: Date) => d.toISOString().slice(0, 10);
const utc = (y: number, m: number, d: number) => new Date(Date.UTC(y, m, d));
const addDays = (date: string, n: number) => iso(new Date(new Date(date + 'T00:00:00Z').getTime() + n * 864e5));
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** ISO week (Monday to Sunday) containing the date, keyed 2026-W41. */
function isoWeek(date: string): ReportPeriod {
  const d = new Date(date + 'T00:00:00Z');
  const monday = new Date(d); monday.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  const thursday = new Date(monday); thursday.setUTCDate(monday.getUTCDate() + 3);       // the ISO year is the year of the week's Thursday
  const yearStart = utc(thursday.getUTCFullYear(), 0, 1);
  const week = Math.floor(((thursday.getTime() - yearStart.getTime()) / 864e5) / 7) + 1;
  const sunday = new Date(monday); sunday.setUTCDate(monday.getUTCDate() + 6);
  return { key: `${thursday.getUTCFullYear()}-W${String(week).padStart(2, '0')}`, from: iso(monday), to: iso(sunday), label: `Week ${week}, ${thursday.getUTCFullYear()} (${iso(monday)} to ${iso(sunday)})` };
}

/** The reporting period of a cadence that contains a date. Annual reports follow the financial year (FY2027 = Jul 2026 – Jun 2027 when it starts in July). */
export function periodContaining(cadence: Exclude<Cadence, 'adhoc'>, date: string, fyStartMonth = 7): ReportPeriod {
  const d = new Date(date + 'T00:00:00Z'), y = d.getUTCFullYear(), m = d.getUTCMonth();
  switch (cadence) {
    case 'weekly': return isoWeek(date);
    case 'monthly': return { key: `${y}-${String(m + 1).padStart(2, '0')}`, from: iso(utc(y, m, 1)), to: iso(utc(y, m + 1, 0)), label: `${MONTHS[m]} ${y}` };
    case 'quarterly': { const q = Math.floor(m / 3); return { key: `${y}-Q${q + 1}`, from: iso(utc(y, q * 3, 1)), to: iso(utc(y, q * 3 + 3, 0)), label: `Q${q + 1} ${y}` }; }
    case 'annual': {
      const startYear = m + 1 >= fyStartMonth ? y : y - 1;                 // calendar year in which this financial year begins
      const from = utc(startYear, fyStartMonth - 1, 1), to = utc(startYear, fyStartMonth - 1 + 12, 0);
      const fy = fyStartMonth === 1 ? startYear : startYear + 1;
      return { key: `FY${fy}`, from: iso(from), to: iso(to), label: `Financial year ${fy}` };
    }
  }
}

export const previousPeriod = (cadence: Exclude<Cadence, 'adhoc'>, p: ReportPeriod, fyStartMonth = 7) => periodContaining(cadence, addDays(p.from, -1), fyStartMonth);

/** End of day, company-local time, `daysAfter` days after the period ends, as a UTC instant. */
export function dueAt(periodEnd: string, daysAfter: number, utcOffsetMinutes: number): Date {
  const [y, m, d] = addDays(periodEnd, daysAfter).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d, 23, 59, 0) - utcOffsetMinutes * 60000);
}
