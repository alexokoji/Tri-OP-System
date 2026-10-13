import { addBusinessMinutes, addMinutes, businessMinutesBetween, minutesBetween, Calendar } from '../src/modules/cx/sla';

// Lagos is UTC+1: 08:30–17:30 local is 07:30–16:30 UTC.
const cal = (holidays: string[] = []): Calendar => ({ offsetMin: 60, startMin: 8 * 60 + 30, endMin: 17 * 60 + 30, holidays: new Set(holidays) });
const at = (iso: string) => new Date(iso);   // helper: ISO in UTC

describe('SLA calendar maths', () => {
  it('counts working time within a day', () => {
    // Monday 2026-10-12 10:00 local (09:00 UTC) + 2 hours = 12:00 local
    expect(addBusinessMinutes(at('2026-10-12T09:00:00Z'), 120, cal()).toISOString()).toBe('2026-10-12T11:00:00.000Z');
  });

  it('rolls over to the next working day after closing time', () => {
    // Monday 16:30 local + 120 min: 60 min today, 60 min next morning -> Tuesday 09:30 local
    expect(addBusinessMinutes(at('2026-10-12T15:30:00Z'), 120, cal()).toISOString()).toBe('2026-10-13T08:30:00.000Z');
  });

  it('starts counting at opening time when raised out of hours or at the weekend', () => {
    // Saturday 11:00 local + 30 min -> Monday 09:00 local
    expect(addBusinessMinutes(at('2026-10-17T10:00:00Z'), 30, cal()).toISOString()).toBe('2026-10-19T08:00:00.000Z');
    // Tuesday 06:00 local (before opening) + 60 -> 09:30 local
    expect(addBusinessMinutes(at('2026-10-13T05:00:00Z'), 60, cal()).toISOString()).toBe('2026-10-13T08:30:00.000Z');
  });

  it('skips public holidays', () => {
    // Friday 16:30 local + 60 with Monday a holiday: 60 min today fits exactly -> Friday 17:30 local
    expect(addBusinessMinutes(at('2026-10-16T15:30:00Z'), 60, cal(['2026-10-19'])).toISOString()).toBe('2026-10-16T16:30:00.000Z');
    // 120 min: 60 Friday, then Mon holiday, so 60 on Tuesday morning -> 09:30 local
    expect(addBusinessMinutes(at('2026-10-16T15:30:00Z'), 120, cal(['2026-10-19'])).toISOString()).toBe('2026-10-20T08:30:00.000Z');
  });

  it('measures working minutes between two moments, ignoring nights, weekends and holidays', () => {
    // Fri 15:30 local to Mon 10:00 local = 120 (Fri 15:30–17:30) + 90 (Mon 08:30–10:00)
    expect(businessMinutesBetween(at('2026-10-16T14:30:00Z'), at('2026-10-19T09:00:00Z'), cal())).toBe(210);
    expect(businessMinutesBetween(at('2026-10-16T14:30:00Z'), at('2026-10-19T09:00:00Z'), cal(['2026-10-19']))).toBe(120);
    expect(businessMinutesBetween(at('2026-10-12T09:00:00Z'), at('2026-10-12T08:00:00Z'), cal())).toBe(0);
  });

  it('is the inverse of add: adding then measuring returns the minutes', () => {
    for (const mins of [30, 240, 540, 1620, 3240]) {
      const from = at('2026-10-14T10:20:00Z');
      expect(businessMinutesBetween(from, addBusinessMinutes(from, mins, cal()), cal())).toBe(mins);
    }
  });

  it('uses the wall clock for 24x7 policies', () => {
    expect(addMinutes(at('2026-10-17T10:00:00Z'), 90, false, cal()).toISOString()).toBe('2026-10-17T11:30:00.000Z');
    expect(minutesBetween(at('2026-10-17T10:00:00Z'), at('2026-10-17T11:30:00Z'), false, cal())).toBe(90);
  });
});
