import { finish, judge, overall, parsePeriod } from '../src/modules/performance/scoring';

const base = { direction: 'higher_better' as const, kind: 'cumulative' as const, progress: 0.5, green_pct: 100, amber_pct: 80 };

describe('Performance scoring', () => {
  it('parses months and quarters, and measures how far through the period we are', () => {
    expect(parsePeriod('2026-10', new Date('2026-10-16T12:00:00Z'))).toMatchObject({ type: 'month', from: '2026-10-01', to: '2026-10-31' });
    expect(parsePeriod('2026-10', new Date('2026-10-16T12:00:00Z')).progress).toBeCloseTo(0.5, 1);
    expect(parsePeriod('2026-Q4')).toMatchObject({ type: 'quarter', from: '2026-10-01', to: '2026-12-31' });
    expect(parsePeriod('2026-02')).toMatchObject({ to: '2026-02-28' });
    expect(parsePeriod('2026-07', new Date('2026-10-01T00:00:00Z')).progress).toBe(1);        // a finished period
    expect(parsePeriod('2027-01', new Date('2026-10-01T00:00:00Z')).progress).toBe(0);        // not started
    expect(() => parsePeriod('October')).toThrow(RangeError);
    expect(() => parsePeriod('2026-13')).toThrow(RangeError);
  });

  it('turns components into values', () => {
    expect(finish('sum', 500, null)).toBe(500);
    expect(finish('percent', 3, 4)).toBe(75);
    expect(finish('avg', 90, 4)).toBe(22.5);
    expect(finish('percent', 0, 0)).toBeNull();
  });

  it('judges cumulative KPIs against pace, not the full target', () => {
    // Half way through the month with half the target done is on track
    expect(judge({ ...base, actual: 50, target: 100 })).toMatchObject({ achievement_pct: 100, expected: 50, status: 'green' });
    expect(judge({ ...base, actual: 42, target: 100 })).toMatchObject({ achievement_pct: 84, status: 'amber' });
    expect(judge({ ...base, actual: 20, target: 100 })).toMatchObject({ status: 'red' });
    expect(judge({ ...base, actual: 100, target: 100, progress: 1 })).toMatchObject({ achievement_pct: 100, status: 'green' });
  });

  it('does not judge cumulative KPIs in the first days of a period', () => {
    expect(judge({ ...base, actual: 0, target: 100, progress: 0.03 }).status).toBe('early');
  });

  it('judges rates against the whole target', () => {
    expect(judge({ ...base, kind: 'rate', actual: 90, target: 95 })).toMatchObject({ achievement_pct: 94.7, status: 'amber' });
    expect(judge({ ...base, kind: 'rate', actual: 96, target: 95 }).status).toBe('green');
  });

  it('inverts lower-is-better KPIs', () => {
    const lower = { ...base, direction: 'lower_better' as const, kind: 'snapshot' as const };
    expect(judge({ ...lower, actual: 0, target: 5 })).toMatchObject({ achievement_pct: 150, status: 'green' });
    expect(judge({ ...lower, actual: 5, target: 5 }).status).toBe('green');
    expect(judge({ ...lower, actual: 6, target: 5 }).status).toBe('amber');        // 83%
    expect(judge({ ...lower, actual: 10, target: 5 }).status).toBe('red');
    expect(judge({ ...lower, actual: 3, target: 0 }).status).toBe('red');
  });

  it('says so when there is nothing to judge', () => {
    expect(judge({ ...base, actual: 10, target: null }).status).toBe('no_target');
    expect(judge({ ...base, actual: null, target: 10 }).status).toBe('no_data');
  });

  it('combines KPIs by weight, capping outliers, and ignores unjudged ones', () => {
    const o = overall([
      { weight: 3, achievement_pct: 150, status: 'green' },    // capped at 120
      { weight: 1, achievement_pct: 40, status: 'red' },
      { weight: 5, achievement_pct: null, status: 'no_target' },
    ]);
    expect(o).toEqual({ score: 100, status: 'green', scored: 2 });
    expect(overall([{ weight: 1, achievement_pct: 70, status: 'red' }]).status).toBe('red');
    expect(overall([{ weight: 1, achievement_pct: 85, status: 'amber' }]).status).toBe('amber');
    expect(overall([])).toEqual({ score: null, status: 'no_data', scored: 0 });
  });
});
