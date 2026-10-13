export interface GanttTask { id: string; start: string | null; end: string | null; deps: string[]; done?: boolean }
export interface GanttRow { id: string; duration_days: number; earliest_start: number; earliest_finish: number; slack_days: number; critical: boolean; conflict: boolean; cycle?: boolean }

const dayNum = (iso: string) => Math.floor(new Date(iso + 'T00:00:00Z').getTime() / 864e5);

/**
 * Critical path over durations (day offsets from the first task), plus "conflict" when a task is planned to start
 * before something it depends on is planned to finish. Tasks caught in a dependency cycle are flagged and left out of the path.
 */
export function analyse(tasks: GanttTask[]): { rows: GanttRow[]; project_days: number } {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const dur = (t: GanttTask) => (t.start && t.end ? Math.max(1, dayNum(t.end) - dayNum(t.start) + 1) : 1);
  const deps = (t: GanttTask) => t.deps.filter((d) => byId.has(d));
  // Topological order (Kahn)
  const indeg = new Map(tasks.map((t) => [t.id, deps(t).length]));
  const succ = new Map<string, string[]>(tasks.map((t) => [t.id, []]));
  for (const t of tasks) for (const d of deps(t)) succ.get(d)!.push(t.id);
  const order: string[] = [];
  const queue = tasks.filter((t) => indeg.get(t.id) === 0).map((t) => t.id);
  while (queue.length) {
    const id = queue.shift()!;
    order.push(id);
    for (const s of succ.get(id)!) { indeg.set(s, indeg.get(s)! - 1); if (indeg.get(s) === 0) queue.push(s); }
  }
  const cyclic = new Set(tasks.filter((t) => !order.includes(t.id)).map((t) => t.id));
  const es = new Map<string, number>(), ef = new Map<string, number>();
  for (const id of order) {
    const t = byId.get(id)!;
    const start = Math.max(0, ...deps(t).map((d) => ef.get(d) ?? 0));
    es.set(id, start); ef.set(id, start + dur(t));
  }
  const projectDays = Math.max(0, ...[...ef.values()]);
  const lf = new Map<string, number>(), ls = new Map<string, number>();
  for (const id of [...order].reverse()) {
    const t = byId.get(id)!;
    const finish = Math.min(projectDays, ...succ.get(id)!.filter((s) => !cyclic.has(s)).map((s) => ls.get(s) ?? projectDays));
    lf.set(id, finish); ls.set(id, finish - dur(t));
  }
  const rows = tasks.map((t): GanttRow => {
    if (cyclic.has(t.id)) return { id: t.id, duration_days: dur(t), earliest_start: 0, earliest_finish: 0, slack_days: 0, critical: false, conflict: false, cycle: true };
    const slack = ls.get(t.id)! - es.get(t.id)!;
    const conflict = !!t.start && deps(t).some((d) => { const p = byId.get(d)!; return !!p.end && dayNum(t.start!) <= dayNum(p.end) && !p.done; });
    return { id: t.id, duration_days: dur(t), earliest_start: es.get(t.id)!, earliest_finish: ef.get(t.id)!, slack_days: slack, critical: slack === 0 && !t.done, conflict };
  });
  return { rows, project_days: projectDays };
}
