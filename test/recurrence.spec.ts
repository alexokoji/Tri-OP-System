import { nextOccurrence, Recurrence, validateRecurrence } from '../src/modules/ops/recurrence';

const next = (r: Recurrence, after: string) => nextOccurrence(r, new Date(after), 60)?.toISOString();   // Lagos, UTC+1

describe('Recurring task schedules', () => {
  it('runs daily at the given local time', () => {
    expect(next({ freq: 'daily', time: '07:00', starts_on: '2026-10-01' }, '2026-10-13T05:00:00Z')).toBe('2026-10-13T06:00:00.000Z');   // 07:00 local is 06:00 UTC, still ahead
    expect(next({ freq: 'daily', time: '07:00', starts_on: '2026-10-01' }, '2026-10-13T06:00:00Z')).toBe('2026-10-14T06:00:00.000Z');   // already passed today
  });

  it('can skip weekends for daily site checks', () => {
    const r: Recurrence = { freq: 'daily', time: '08:00', weekdays: [1, 2, 3, 4, 5], starts_on: '2026-10-01' };
    expect(next(r, '2026-10-16T10:00:00Z')).toBe('2026-10-19T07:00:00.000Z');                                // Friday evening -> Monday
  });

  it('runs weekly on chosen days, every N weeks', () => {
    const r: Recurrence = { freq: 'weekly', weekdays: [1, 3], time: '09:00', starts_on: '2026-10-12' };       // Mon and Wed
    expect(next(r, '2026-10-12T09:00:00Z')).toBe('2026-10-14T08:00:00.000Z');
    expect(next(r, '2026-10-14T09:00:00Z')).toBe('2026-10-19T08:00:00.000Z');
    const fortnightly: Recurrence = { freq: 'weekly', weekdays: [1], interval: 2, time: '09:00', starts_on: '2026-10-12' };
    expect(next(fortnightly, '2026-10-12T09:00:00Z')).toBe('2026-10-26T08:00:00.000Z');
  });

  it('runs monthly on a day, clamped to short months, or on the last day', () => {
    expect(next({ freq: 'monthly', day_of_month: 31, time: '10:00', starts_on: '2026-01-01' }, '2026-02-01T00:00:00Z')).toBe('2026-02-28T09:00:00.000Z');
    expect(next({ freq: 'monthly', day_of_month: 'last', time: '10:00', starts_on: '2026-01-01' }, '2026-10-31T10:00:00Z')).toBe('2026-11-30T09:00:00.000Z');
    expect(next({ freq: 'monthly', day_of_month: 5, interval: 3, time: '10:00', starts_on: '2026-01-01' }, '2026-01-06T00:00:00Z')).toBe('2026-04-05T09:00:00.000Z');
  });

  it('does not start before its anchor date', () => {
    expect(next({ freq: 'daily', time: '08:00', starts_on: '2027-01-01' }, '2026-10-13T00:00:00Z')).toBe('2027-01-01T07:00:00.000Z');
  });

  it('validates rules', () => {
    expect(validateRecurrence({ freq: 'weekly' })).toMatch(/weekdays/);
    expect(validateRecurrence({ freq: 'monthly' })).toMatch(/day_of_month/);
    expect(validateRecurrence({ freq: 'daily', time: '25:00' })).toMatch(/time/);
    expect(validateRecurrence({ freq: 'daily', interval: 0 })).toMatch(/interval/);
    expect(validateRecurrence({ freq: 'monthly', day_of_month: 'last', time: '17:30' })).toBeNull();
  });
});
