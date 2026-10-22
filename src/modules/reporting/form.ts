export type Section =
  | { type: 'text'; key: string; title: string; required?: boolean; max_length?: number; help?: string }
  | { type: 'number'; key: string; title: string; required?: boolean; min?: number; max?: number; unit?: string }
  | { type: 'followups'; key: string; title: string; help?: string }
  | { type: 'figures'; key: string; title: string; rows: FigureRow[] }
  | { type: 'declaration'; key: string; title: string; text: string };

export interface FigureRow {
  key: string; label: string; unit?: 'count' | 'kobo' | 'percent' | 'minutes' | 'hours' | 'score';
  /** A system data source (see GET /performance/providers). When set, the system calculates the figure and the person confirms or explains it. */
  source?: string;
  /** Whether the system figure covers the person alone or their whole department. */
  basis?: 'self' | 'department';
  required?: boolean;
}

export interface FigureValue { value: number | null; note?: string }
export interface FollowUp { item: string; status: 'done' | 'in_progress' | 'blocked' | 'not_started'; comment?: string }
export interface Issue { section: string; message: string }

export const FOLLOWUP_STATUSES = ['done', 'in_progress', 'blocked', 'not_started'] as const;
const SECTION_TYPES = ['text', 'number', 'followups', 'figures', 'declaration'];

/** Checks that a template's form is well formed: unique keys, known types, figure rows with keys. */
export function validateSections(sections: unknown): Issue[] {
  const issues: Issue[] = [];
  if (!Array.isArray(sections) || !sections.length) return [{ section: '', message: 'A template needs at least one section' }];
  const seen = new Set<string>();
  for (const s of sections as any[]) {
    if (!s || typeof s !== 'object' || !SECTION_TYPES.includes(s.type)) { issues.push({ section: s?.key ?? '', message: `Unknown section type ${s?.type}` }); continue; }
    if (!/^[a-z][a-z0-9_]{1,40}$/.test(s.key ?? '')) issues.push({ section: s.key ?? '', message: 'Section keys are lowercase letters, digits and underscores' });
    if (seen.has(s.key)) issues.push({ section: s.key, message: 'Duplicate section key' });
    seen.add(s.key);
    if (!s.title) issues.push({ section: s.key, message: 'Every section needs a title' });
    if (s.type === 'declaration' && !s.text) issues.push({ section: s.key, message: 'A declaration needs its wording' });
    if (s.type === 'figures') {
      if (!Array.isArray(s.rows) || !s.rows.length) issues.push({ section: s.key, message: 'A figures section needs at least one row' });
      const rk = new Set<string>();
      for (const r of s.rows ?? []) {
        if (!r.key || !r.label) issues.push({ section: s.key, message: 'Every figure needs a key and a label' });
        if (rk.has(r.key)) issues.push({ section: s.key, message: `Duplicate figure ${r.key}` });
        rk.add(r.key);
      }
    }
  }
  return issues;
}

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** Rows a person adds to a figures table beyond the template's own (for example "Site visits made"), kept with the submission under this key. */
export const EXTRA = '_extra';
export interface ExtraFigure { label: string; value: number | null; unit?: 'count' | 'kobo' | 'percent'; note?: string }
export const MAX_EXTRA_ROWS = 20;
function validateExtraRows(section: string, rows: unknown, final: boolean): Issue[] {
  if (rows === undefined || rows === null) return [];
  if (!Array.isArray(rows)) return [{ section, message: 'Extra figures must be a list' }];
  const issues: Issue[] = [];
  if (rows.length > MAX_EXTRA_ROWS) issues.push({ section, message: `At most ${MAX_EXTRA_ROWS} extra rows can be added` });
  rows.slice(0, MAX_EXTRA_ROWS).forEach((r: any, i: number) => {
    const at = `Extra row ${i + 1}`;
    if (!r || typeof r !== 'object' || typeof r.label !== 'string' || !r.label.trim()) issues.push({ section, message: `${at} needs a name` });
    else if (r.label.length > 80) issues.push({ section, message: `${at}: the name is too long (80 characters at most)` });
    if (r?.value !== undefined && r.value !== null && (!isNum(r.value) || r.value < 0)) issues.push({ section, message: `${at} must be a number of zero or more` });
    else if (final && (r?.value === undefined || r.value === null)) issues.push({ section, message: `${at} needs a figure, or remove the row` });
    if (r?.unit !== undefined && !['count', 'kobo', 'percent'].includes(r.unit)) issues.push({ section, message: `${at}: the unit must be count, kobo or percent` });
    if (r?.note !== undefined && (typeof r.note !== 'string' || r.note.length > 200)) issues.push({ section, message: `${at}: the note is too long (200 characters at most)` });
  });
  return issues;
}

/**
 * Checks a person's answers against the form. A draft only has to be well formed; a final submission must also be complete
 * (required text filled, every required figure given, declarations ticked).
 */
export function validateContent(sections: Section[], content: Record<string, any>, final: boolean): Issue[] {
  const issues: Issue[] = [];
  const known = new Set(sections.map((s) => s.key));
  for (const k of Object.keys(content ?? {})) if (!known.has(k)) issues.push({ section: k, message: 'This section is not part of the report' });
  for (const s of sections) {
    const v = content?.[s.key];
    const missing = v === undefined || v === null || v === '';
    const need = (msg: string) => { if (final) issues.push({ section: s.key, message: msg }); };
    switch (s.type) {
      case 'text':
        if (!missing && typeof v !== 'string') issues.push({ section: s.key, message: 'Must be text' });
        else if (missing || !String(v).trim()) { if (s.required) need('Required'); }
        else if (s.max_length && String(v).length > s.max_length) issues.push({ section: s.key, message: `Too long (maximum ${s.max_length} characters)` });
        break;
      case 'number':
        if (missing) { if (s.required) need('Required'); }
        else if (!isNum(v)) issues.push({ section: s.key, message: 'Must be a number' });
        else if ((s.min !== undefined && v < s.min) || (s.max !== undefined && v > s.max)) issues.push({ section: s.key, message: `Must be between ${s.min ?? '-∞'} and ${s.max ?? '∞'}` });
        break;
      case 'followups':
        if (!missing && !Array.isArray(v)) { issues.push({ section: s.key, message: 'Must be a list' }); break; }
        for (const [i, f] of ((v ?? []) as FollowUp[]).entries()) {
          if (!f?.item || !String(f.item).trim()) issues.push({ section: s.key, message: `Item ${i + 1} has no description` });
          if (!FOLLOWUP_STATUSES.includes(f?.status)) issues.push({ section: s.key, message: `Item ${i + 1} needs a status (${FOLLOWUP_STATUSES.join(', ')})` });
          if (f?.status === 'blocked' && final && !String(f.comment ?? '').trim()) issues.push({ section: s.key, message: `Item ${i + 1} is blocked: say what is blocking it` });
        }
        break;
      case 'figures': {
        if (!missing && (typeof v !== 'object' || Array.isArray(v))) { issues.push({ section: s.key, message: 'Must be an object of figures' }); break; }
        const rows = new Set(s.rows.map((r) => r.key));
        for (const k of Object.keys(v ?? {})) if (k !== EXTRA && !rows.has(k)) issues.push({ section: s.key, message: `Unknown figure ${k}` });
        issues.push(...validateExtraRows(s.key, (v ?? {})[EXTRA], final));
        for (const r of s.rows) {
          const fv = (v ?? {})[r.key] as FigureValue | undefined;
          if (fv?.value !== undefined && fv.value !== null && !isNum(fv.value)) issues.push({ section: s.key, message: `${r.label} must be a number` });
          else if (fv?.value !== undefined && fv.value !== null && fv.value < 0) issues.push({ section: s.key, message: `${r.label} cannot be negative` });
          else if (r.required && (fv?.value === undefined || fv.value === null)) need(`${r.label} is required`);
        }
        break;
      }
      case 'declaration':
        if (!missing && v !== true && v !== false) issues.push({ section: s.key, message: 'Must be true or false' });
        else if (v !== true) need('The declaration must be confirmed');
        break;
    }
  }
  return issues;
}
