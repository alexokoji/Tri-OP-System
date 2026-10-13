import { attendancePct, combine, weightedPct, weightsProblem } from '../src/modules/learning/ca';
import { BankQuestion, draw, forTaker, markAnswer, markAttempt, pct, shuffle } from '../src/modules/learning/marking';
import { inAudience } from '../src/modules/learning/audience';

const mcq = (id: string, correct: string, points = 1): BankQuestion => ({ id, kind: 'mcq', prompt: id, options: [{ key: 'a', text: 'A' }, { key: 'b', text: 'B' }, { key: 'c', text: 'C' }], correct: [correct], points });
const multi: BankQuestion = { id: 'm', kind: 'multi', prompt: 'm', options: [{ key: 'a', text: 'A' }, { key: 'b', text: 'B' }, { key: 'c', text: 'C' }], correct: ['a', 'c'], points: 2 };
const short: BankQuestion = { id: 's', kind: 'short', prompt: 's', options: null, correct: null, points: 5 };

describe('continuous assessment', () => {
  it('checks weights', () => {
    expect(weightsProblem({ attendance: 10, assignments: 30, assessments: 50, reading: 10 })).toBeNull();
    expect(weightsProblem({ attendance: 10, assignments: 30, assessments: 50, reading: 20 })).toMatch(/add up to 110/);
    expect(weightsProblem({ attendance: -10, assignments: 60, assessments: 50, reading: 0 })).toMatch(/whole number/);
    expect(weightsProblem({ attendance: 12.5, assignments: 30, assessments: 50, reading: 7.5 })).toMatch(/whole number/);
  });
  it('gives full credit for present, half for late, none for absent, and ignores excused', () => {
    expect(attendancePct(['present', 'late', 'absent', 'excused'])).toBe(50);
    expect(attendancePct(['excused', null])).toBeNull();
    expect(attendancePct(['present', 'present'])).toBe(100);
  });
  it('averages items by weight and skips those with no result', () => {
    expect(weightedPct([{ pct: 80, weight: 1 }, { pct: 50, weight: 3 }, { pct: null, weight: 5 }])).toBe(57.5);
    expect(weightedPct([{ pct: null, weight: 1 }])).toBeNull();
  });
  it('re-weights over the components that have results', () => {
    const w = { attendance: 10, assignments: 30, assessments: 50, reading: 10 };
    expect(combine(w, { attendance: 100, assignments: 80, assessments: 60, reading: 100 })).toEqual({ score: 74, used: ['attendance', 'assignments', 'assessments', 'reading'] });
    expect(combine(w, { attendance: 100, assignments: null, assessments: 60, reading: null }).score).toBe(66.7);
    expect(combine(w, {}).score).toBeNull();
    expect(combine({ ...w, reading: 0, assessments: 60 }, { reading: 100, assessments: 50, attendance: null, assignments: null }).used).toEqual(['assessments']);
  });
});

describe('marking', () => {
  it('marks single and multiple choice all-or-nothing and leaves short answers for a person', () => {
    expect(markAnswer(mcq('q', 'b'), 'b')).toBe(1);
    expect(markAnswer(mcq('q', 'b'), 'a')).toBe(0);
    expect(markAnswer(mcq('q', 'b'), undefined)).toBe(0);
    expect(markAnswer(multi, ['c', 'a'])).toBe(2);
    expect(markAnswer(multi, ['a'])).toBe(0);
    expect(markAnswer(multi, ['a', 'b', 'c'])).toBe(0);
    expect(markAnswer(short, 'anything')).toBeNull();
  });
  it('scores an attempt, flagging answered short answers as pending and keeping given marks', () => {
    const qs = [mcq('q1', 'a'), mcq('q2', 'b'), short];
    const r = markAttempt(qs, { q1: 'a', q2: 'c', s: 'My answer' });
    expect(r).toMatchObject({ score: 1, max: 7, pending: ['s'] });
    expect(markAttempt(qs, { q1: 'a', q2: 'c', s: 'My answer' }, { s: 4 })).toMatchObject({ score: 5, pending: [] });
    expect(markAttempt(qs, { q1: 'a' })).toMatchObject({ score: 1, pending: [] });
    expect(pct(5, 7)).toBe(71.4);
    expect(pct(0, 0)).toBe(0);
  });
  it('draws the requested number at random without the answer key leaking to the taker', () => {
    const bank = Array.from({ length: 10 }, (_, i) => mcq(`q${i}`, 'a'));
    const d = draw(bank, 4, true);
    expect(d).toHaveLength(4);
    expect(new Set(d.map((q) => q.id)).size).toBe(4);
    expect(() => draw(bank, 11, false)).toThrow(/only 10/);
    const shown = forTaker(d[0]) as any;
    expect(shown.correct).toBeUndefined();
    expect(shown.options).toHaveLength(3);
  });
  it('shuffles fairly', () => {
    const counts: Record<string, number> = {};
    for (let i = 0; i < 3000; i++) { const k = shuffle([1, 2, 3]).join(''); counts[k] = (counts[k] ?? 0) + 1; }
    expect(Object.keys(counts)).toHaveLength(6);
    expect(Math.min(...Object.values(counts))).toBeGreaterThan(400);
    expect(shuffle([1, 2, 3, 4], () => 0)).toEqual([2, 3, 4, 1]);
  });
});

describe('audience', () => {
  const p = { id: 'u1', department_id: 'd1', roles: ['sales_executive'] };
  it('matches cohorts', () => {
    expect(inAudience({ type: 'all' }, p)).toBe(true);
    expect(inAudience(null, p)).toBe(true);
    expect(inAudience({ type: 'departments', ids: ['d1'] }, p)).toBe(true);
    expect(inAudience({ type: 'departments', ids: ['d2'] }, p)).toBe(false);
    expect(inAudience({ type: 'roles', keys: ['staff', 'sales_executive'] }, p)).toBe(true);
    expect(inAudience({ type: 'users', ids: ['u2'] }, p)).toBe(false);
    expect(inAudience({ type: 'departments', ids: ['d1'] }, { ...p, department_id: null })).toBe(false);
  });
});
