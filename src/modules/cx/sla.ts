/**
 * SLA clock maths. Business-hours policies count only working time (Mon–Fri, outside public holidays, between the
 * company's opening and closing times in its own timezone); 24x7 policies count every minute.
 * Everything works in a "local frame": a UTC timestamp shifted by the company's UTC offset.
 */
export interface Calendar { offsetMin: number; startMin: number; endMin: number; holidays: Set<string> }

const DAY = 864e5;
const MIN = 60000;
const toLocal = (d: Date, cal: Calendar) => d.getTime() + cal.offsetMin * MIN;
const fromLocal = (ms: number, cal: Calendar) => new Date(ms - cal.offsetMin * MIN);
const dayStart = (ms: number) => Math.floor(ms / DAY) * DAY;
const dateKey = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const isWorkDay = (ms: number, cal: Calendar) => ![0, 6].includes(new Date(ms).getUTCDay()) && !cal.holidays.has(dateKey(ms));

export const hhmmToMinutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/** The moment `minutes` of working time after `from`. */
export function addBusinessMinutes(from: Date, minutes: number, cal: Calendar): Date {
  let t = toLocal(from, cal), left = Math.max(0, minutes);
  for (let guard = 0; guard < 3700; guard++) {
    const day = dayStart(t);
    if (isWorkDay(day, cal)) {
      const open = day + cal.startMin * MIN, close = day + cal.endMin * MIN;
      if (t < open) t = open;
      if (t < close) {
        const avail = (close - t) / MIN;
        if (left <= avail) return fromLocal(t + left * MIN, cal);
        left -= avail;
      }
    }
    t = day + DAY + cal.startMin * MIN;       // start of the next day's working window
  }
  return fromLocal(t, cal);
}

/** Working minutes between two moments (0 if `to` is not after `from`). */
export function businessMinutesBetween(from: Date, to: Date, cal: Calendar): number {
  const a = toLocal(from, cal), b = toLocal(to, cal);
  if (b <= a) return 0;
  let total = 0;
  for (let day = dayStart(a); day <= b; day += DAY) {
    if (!isWorkDay(day, cal)) continue;
    const open = Math.max(day + cal.startMin * MIN, a), close = Math.min(day + cal.endMin * MIN, b);
    if (close > open) total += (close - open) / MIN;
  }
  return Math.round(total);
}

export const addMinutes = (from: Date, minutes: number, businessHours: boolean, cal: Calendar) =>
  businessHours ? addBusinessMinutes(from, minutes, cal) : new Date(from.getTime() + minutes * MIN);

export const minutesBetween = (from: Date, to: Date, businessHours: boolean, cal: Calendar) =>
  businessHours ? businessMinutesBetween(from, to, cal) : Math.max(0, Math.round((to.getTime() - from.getTime()) / MIN));
