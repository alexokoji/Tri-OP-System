export type Light = 'green' | 'amber' | 'red';
export type Status = Light | 'no_data' | 'no_target' | 'early';
export interface Period { key: string; type: 'month' | 'quarter'; from: string; to: string; progress: number }

const iso = (d: Date) => d.toISOString().slice(0, 10);

/** '2026-10' (month) or '2026-Q4' (quarter). `progress` is how much of the period has elapsed (0 to 1). */
export function parsePeriod(key: string | undefined, now = new Date()): Period {
  const k = key ?? iso(now).slice(0, 7);
  let from: Date, to: Date, type: Period['type'];
  const m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(k), q = /^(\d{4})-Q([1-4])$/.exec(k);
  if (m) { type = 'month'; from = new Date(Date.UTC(+m[1], +m[2] - 1, 1)); to = new Date(Date.UTC(+m[1], +m[2], 0)); }
  else if (q) { type = 'quarter'; from = new Date(Date.UTC(+q[1], (+q[2] - 1) * 3, 1)); to = new Date(Date.UTC(+q[1], +q[2] * 3, 0)); }
  else throw new RangeError('period must be YYYY-MM or YYYY-Qn');
  const total = (to.getTime() - from.getTime()) / 864e5 + 1;
  const elapsed = (Math.min(now.getTime(), to.getTime() + 864e5 - 1) - from.getTime()) / 864e5;
  return { key: k, type, from: iso(from), to: iso(to), progress: Math.max(0, Math.min(1, Math.round((elapsed / total) * 1000) / 1000)) };
}

/** How a provider's per-person components become a number: a sum, a percentage (num/den) or an average (num/den). */
export function finish(mode: 'sum' | 'percent' | 'avg', num: number, den: number | null): number | null {
  if (mode === 'sum') return num;
  if (!den) return null;
  const v = mode === 'percent' ? (num / den) * 100 : num / den;
  return Math.round(v * 100) / 100;
}

export interface Judged { achievement_pct: number | null; expected: number | null; status: Status }

/**
 * Achievement against target. Cumulative KPIs (sales, counts) are judged against where the person should be by now
 * (target × share of the period elapsed); rates and snapshots against the full target. Lower-is-better KPIs invert.
 */
export function judge(o: { actual: number | null; target: number | null; direction: 'higher_better' | 'lower_better'; kind: 'cumulative' | 'rate' | 'snapshot'; progress: number; green_pct: number; amber_pct: number }): Judged {
  if (o.target === null) return { achievement_pct: null, expected: null, status: 'no_target' };
  if (o.actual === null) return { achievement_pct: null, expected: o.target, status: 'no_data' };
  if (o.kind === 'cumulative' && o.progress < 0.1) return { achievement_pct: null, expected: Math.round(o.target * o.progress * 100) / 100, status: 'early' };
  const expected = o.kind === 'cumulative' ? o.target * o.progress : o.target;
  let ach: number;
  if (o.direction === 'higher_better') ach = expected > 0 ? (o.actual / expected) * 100 : 100;
  else ach = o.actual <= 0 ? 150 : expected > 0 ? Math.min(150, (expected / o.actual) * 100) : 0;
  ach = Math.round(ach * 10) / 10;
  return { achievement_pct: ach, expected: Math.round(expected * 100) / 100, status: ach >= o.green_pct ? 'green' : ach >= o.amber_pct ? 'amber' : 'red' };
}

/** Weighted average of achievements (each capped at 120% so one outlier cannot hide failures elsewhere). */
export function overall(items: { weight: number; achievement_pct: number | null; status: Status }[]): { score: number | null; status: Status; scored: number } {
  const scored = items.filter((i) => i.achievement_pct !== null && ['green', 'amber', 'red'].includes(i.status));
  if (!scored.length) return { score: null, status: 'no_data', scored: 0 };
  const w = scored.reduce((n, i) => n + i.weight, 0);
  const score = Math.round((scored.reduce((n, i) => n + Math.min(i.achievement_pct!, 120) * i.weight, 0) / w) * 10) / 10;
  return { score, status: score >= 100 ? 'green' : score >= 80 ? 'amber' : 'red', scored: scored.length };
}
