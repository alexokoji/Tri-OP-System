import { dueAt, periodContaining, previousPeriod } from '../src/modules/reporting/periods';
import { Section, validateContent, validateSections } from '../src/modules/reporting/form';

describe('report periods', () => {
  it('finds the ISO week, including across year ends', () => {
    expect(periodContaining('weekly', '2026-10-14')).toMatchObject({ key: '2026-W42', from: '2026-10-12', to: '2026-10-18' });
    expect(periodContaining('weekly', '2027-01-01')).toMatchObject({ key: '2026-W53', from: '2026-12-28', to: '2027-01-03' });
    expect(periodContaining('weekly', '2025-12-29')).toMatchObject({ key: '2026-W01', from: '2025-12-29' });
  });
  it('finds months, quarters and the financial year', () => {
    expect(periodContaining('monthly', '2026-02-10')).toMatchObject({ key: '2026-02', from: '2026-02-01', to: '2026-02-28' });
    expect(periodContaining('quarterly', '2026-11-30')).toMatchObject({ key: '2026-Q4', from: '2026-10-01', to: '2026-12-31' });
    expect(periodContaining('annual', '2026-10-13', 7)).toMatchObject({ key: 'FY2027', from: '2026-07-01', to: '2027-06-30' });
    expect(periodContaining('annual', '2027-03-01', 7)).toMatchObject({ key: 'FY2027' });
    expect(periodContaining('annual', '2026-03-01', 1)).toMatchObject({ key: 'FY2026', from: '2026-01-01', to: '2026-12-31' });
  });
  it('steps back one period', () => {
    expect(previousPeriod('weekly', periodContaining('weekly', '2026-10-14')).key).toBe('2026-W41');
    expect(previousPeriod('monthly', periodContaining('monthly', '2026-01-05')).key).toBe('2025-12');
    expect(previousPeriod('annual', periodContaining('annual', '2026-10-13', 7), 7).key).toBe('FY2026');
  });
  it('sets the deadline to the end of a local day after the period', () => {
    expect(dueAt('2026-10-18', 2, 60).toISOString()).toBe('2026-10-20T22:59:00.000Z');
    expect(dueAt('2026-10-31', 0, 0).toISOString()).toBe('2026-10-31T23:59:00.000Z');
  });
});

const form: Section[] = [
  { type: 'text', key: 'summary', title: 'Summary', required: true, max_length: 20 },
  { type: 'number', key: 'headcount', title: 'Headcount', min: 0 },
  { type: 'followups', key: 'follow', title: 'Follow-ups' },
  { type: 'figures', key: 'figs', title: 'Figures', rows: [{ key: 'sales', label: 'Sales', required: true }, { key: 'calls', label: 'Calls' }] },
  { type: 'declaration', key: 'decl', title: 'Declaration', text: 'I confirm' },
];

describe('report form', () => {
  it('accepts a well formed template and rejects broken ones', () => {
    expect(validateSections(form)).toEqual([]);
    expect(validateSections([])).toHaveLength(1);
    expect(validateSections([{ type: 'text', key: 'a', title: 'A' }, { type: 'text', key: 'a', title: 'A' }]).map((i) => i.message)).toContain('Duplicate section key');
    expect(validateSections([{ type: 'chart', key: 'x', title: 'X' }])[0].message).toMatch(/Unknown section type/);
    expect(validateSections([{ type: 'figures', key: 'figs', title: 'F', rows: [] }])[0].message).toMatch(/at least one row/);
  });
  it('lets a draft be incomplete but not malformed', () => {
    expect(validateContent(form, {}, false)).toEqual([]);
    expect(validateContent(form, { headcount: 'many' }, false)[0].message).toBe('Must be a number');
    expect(validateContent(form, { unknown: 1 }, false)[0].message).toMatch(/not part of the report/);
    expect(validateContent(form, { summary: 'x'.repeat(21) }, false)[0].message).toMatch(/Too long/);
  });
  it('requires a complete form to submit', () => {
    const msgs = validateContent(form, {}, true).map((i) => `${i.section}:${i.message}`);
    expect(msgs).toEqual(expect.arrayContaining(['summary:Required', 'figs:Sales is required', 'decl:The declaration must be confirmed']));
    const ok = { summary: 'Fine', figs: { sales: { value: 3 } }, decl: true, follow: [{ item: 'Chase vendor', status: 'done' }] };
    expect(validateContent(form, ok, true)).toEqual([]);
  });
  it('checks follow-up items and figures', () => {
    const base = { summary: 'Fine', figs: { sales: { value: 3 } }, decl: true };
    expect(validateContent(form, { ...base, follow: [{ item: '', status: 'done' }] }, true)[0].message).toMatch(/no description/);
    expect(validateContent(form, { ...base, follow: [{ item: 'x', status: 'maybe' }] }, true)[0].message).toMatch(/needs a status/);
    expect(validateContent(form, { ...base, follow: [{ item: 'x', status: 'blocked' }] }, true)[0].message).toMatch(/what is blocking/);
    expect(validateContent(form, { ...base, figs: { sales: { value: -1 } } }, true)[0].message).toMatch(/negative/);
    expect(validateContent(form, { ...base, figs: { sales: { value: 1 }, ghost: { value: 1 } } }, true)[0].message).toMatch(/Unknown figure/);
  });
});
