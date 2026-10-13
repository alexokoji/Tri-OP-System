import { analyse } from '../src/modules/ops/gantt';

const t = (id: string, start: string, end: string, deps: string[] = [], done = false) => ({ id, start, end, deps, done });

describe('Gantt analysis', () => {
  it('finds the critical path and the slack on other branches', () => {
    // A(3d) -> B(2d) -> D(1d);  A -> C(1d) -> D.  A-B-D is the longest chain.
    const { rows, project_days } = analyse([
      t('A', '2026-10-05', '2026-10-07'), t('B', '2026-10-08', '2026-10-09', ['A']),
      t('C', '2026-10-08', '2026-10-08', ['A']), t('D', '2026-10-12', '2026-10-12', ['B', 'C']),
    ]);
    const r = Object.fromEntries(rows.map((x) => [x.id, x]));
    expect(project_days).toBe(6);
    expect([r.A.critical, r.B.critical, r.D.critical]).toEqual([true, true, true]);
    expect(r.C).toMatchObject({ critical: false, slack_days: 1 });
    expect(r.D).toMatchObject({ earliest_start: 5, earliest_finish: 6 });
  });

  it('flags a task planned to start before its prerequisite finishes', () => {
    const { rows } = analyse([t('A', '2026-10-05', '2026-10-09'), t('B', '2026-10-07', '2026-10-08', ['A'])]);
    expect(rows.find((x) => x.id === 'B')!.conflict).toBe(true);
    const ok = analyse([t('A', '2026-10-05', '2026-10-09'), t('B', '2026-10-10', '2026-10-12', ['A'])]);
    expect(ok.rows.find((x) => x.id === 'B')!.conflict).toBe(false);
  });

  it('does not flag a conflict once the prerequisite is done, and drops finished work from the critical path', () => {
    const { rows } = analyse([t('A', '2026-10-05', '2026-10-09', [], true), t('B', '2026-10-07', '2026-10-08', ['A'])]);
    expect(rows.find((x) => x.id === 'B')!.conflict).toBe(false);
    expect(rows.find((x) => x.id === 'A')!.critical).toBe(false);
  });

  it('flags dependency cycles without hanging', () => {
    const { rows } = analyse([t('A', '2026-10-05', '2026-10-06', ['B']), t('B', '2026-10-07', '2026-10-08', ['A']), t('C', '2026-10-05', '2026-10-05')]);
    expect(rows.filter((x) => x.cycle).map((x) => x.id).sort()).toEqual(['A', 'B']);
    expect(rows.find((x) => x.id === 'C')!.critical).toBe(true);
  });

  it('handles tasks with no dates and no tasks', () => {
    expect(analyse([]).project_days).toBe(0);
    expect(analyse([{ id: 'X', start: null, end: null, deps: [] }]).rows[0].duration_days).toBe(1);
  });
});
