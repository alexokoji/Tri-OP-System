export interface Weights { attendance: number; assignments: number; assessments: number; reading: number }
export type Component = keyof Weights;
export const COMPONENTS: Component[] = ['attendance', 'assignments', 'assessments', 'reading'];

/** Weights must be whole numbers, none negative, adding up to 100. Returns a message when they are not. */
export function weightsProblem(w: Partial<Weights>): string | null {
  for (const k of COMPONENTS) if (!Number.isInteger(w[k]) || (w[k] as number) < 0) return `${k} must be a whole number of 0 or more`;
  const total = COMPONENTS.reduce((n, k) => n + (w[k] as number), 0);
  return total === 100 ? null : `The weights add up to ${total}; they must add up to 100`;
}

/** Attendance credit: present counts fully, late counts half, absent nothing; excused sessions are left out altogether. */
export function attendancePct(marks: (string | null)[]): number | null {
  const counted = marks.filter((m) => m && m !== 'excused');
  if (!counted.length) return null;
  const credit = counted.reduce((n, m) => n + (m === 'present' ? 1 : m === 'late' ? 0.5 : 0), 0);
  return round1((credit / counted.length) * 100);
}

/** A weighted average of percentages, where each item has its own weight. Items without a result are left out. */
export function weightedPct(items: { pct: number | null; weight: number }[]): number | null {
  const have = items.filter((i) => i.pct !== null);
  const w = have.reduce((n, i) => n + i.weight, 0);
  return w ? round1(have.reduce((n, i) => n + (i.pct as number) * i.weight, 0) / w) : null;
}

/**
 * The continuous assessment score: each component's percentage times its weight. A component with nothing to measure yet
 * (no assignments set, no sessions held) is left out and the rest are re-weighted, so nobody is marked down for work that has not happened.
 */
export function combine(weights: Weights, parts: Partial<Record<Component, number | null>>): { score: number | null; used: Component[] } {
  const used = COMPONENTS.filter((k) => parts[k] !== null && parts[k] !== undefined && weights[k] > 0);
  const total = used.reduce((n, k) => n + weights[k], 0);
  if (!total) return { score: null, used: [] };
  return { score: round1(used.reduce((n, k) => n + (parts[k] as number) * weights[k], 0) / total), used };
}

export const round1 = (n: number) => Math.round(n * 10) / 10;
