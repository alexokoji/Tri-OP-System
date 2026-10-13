export interface Recurrence {
  freq: 'daily' | 'weekly' | 'monthly';
  interval?: number;                  // every N days / weeks / months (default 1)
  weekdays?: number[];                // 0=Sun..6=Sat. weekly: which days; daily: restrict to these days (e.g. [1,2,3,4,5])
  day_of_month?: number | 'last';     // monthly
  time?: string;                      // 'HH:MM' local (default 08:00)
  starts_on?: string;                 // 'YYYY-MM-DD' anchor for intervals (default: today)
}

const DAY = 864e5;
const dayNum = (iso: string) => Math.floor(new Date(iso + 'T00:00:00Z').getTime() / DAY);
const iso = (n: number) => new Date(n * DAY).toISOString().slice(0, 10);

export function validateRecurrence(r: Recurrence): string | null {
  if (!['daily', 'weekly', 'monthly'].includes(r.freq)) return 'freq must be daily, weekly or monthly';
  if (r.interval !== undefined && (!Number.isInteger(r.interval) || r.interval < 1 || r.interval > 52)) return 'interval must be between 1 and 52';
  if (r.weekdays?.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) return 'weekdays must be 0 (Sunday) to 6 (Saturday)';
  if (r.freq === 'weekly' && !r.weekdays?.length) return 'weekly rules need weekdays';
  if (r.freq === 'monthly' && !(r.day_of_month === 'last' || (Number.isInteger(r.day_of_month) && (r.day_of_month as number) >= 1 && (r.day_of_month as number) <= 31))) return 'monthly rules need day_of_month (1-31 or "last")';
  if (r.time !== undefined && !/^([01]\d|2[0-3]):[0-5]\d$/.test(r.time)) return 'time must be HH:MM';
  return null;
}

/** First occurrence strictly after `after`, as a UTC instant. `offsetMin` is the company's UTC offset. Returns null if none within ~5 years. */
export function nextOccurrence(r: Recurrence, after: Date, offsetMin: number): Date | null {
  const [hh, mm] = (r.time ?? '08:00').split(':').map(Number);
  const interval = r.interval ?? 1;
  const afterLocal = after.getTime() + offsetMin * 60000;
  const startDay = Math.floor(afterLocal / DAY);
  const anchor = dayNum(r.starts_on ?? iso(startDay));
  for (let d = startDay; d < startDay + 1900; d++) {
    const date = new Date(d * DAY);
    const dow = date.getUTCDay();
    let match = false;
    if (d >= anchor) {
      if (r.freq === 'daily') match = (d - anchor) % interval === 0 && (!r.weekdays?.length || r.weekdays.includes(dow));
      else if (r.freq === 'weekly') {
        const weeks = Math.floor((d - anchor + ((new Date(anchor * DAY).getUTCDay() + 6) % 7)) / 7);   // Monday-based weeks since the anchor week
        match = r.weekdays!.includes(dow) && weeks % interval === 0;
      } else {
        const lastDom = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
        const dom = r.day_of_month === 'last' ? lastDom : Math.min(r.day_of_month as number, lastDom);
        const a = new Date(anchor * DAY);
        const months = (date.getUTCFullYear() - a.getUTCFullYear()) * 12 + date.getUTCMonth() - a.getUTCMonth();
        match = date.getUTCDate() === dom && months % interval === 0;
      }
    }
    if (!match) continue;
    const at = d * DAY + (hh * 60 + mm) * 60000;
    if (at > afterLocal) return new Date(at - offsetMin * 60000);
  }
  return null;
}
