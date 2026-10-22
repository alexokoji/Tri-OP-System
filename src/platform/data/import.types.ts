import { AuthUser } from '../auth/auth.types';
import { Row, Sheet } from './tables';

export interface RowResult { row: number; sheet?: string; status: 'ok' | 'warning' | 'error'; action?: string; label?: string; message?: string }
export interface PlanItem { result: RowResult; apply: () => Promise<{ created?: number; updated?: number; skipped?: number; note?: string }> }
export interface ImportPlan { results: RowResult[]; items: PlanItem[]; summary: Record<string, any> }
export interface ImportHandler {
  kind: string; label: string; about: string; columns: string[]; example: string[];
  plan(sheets: Sheet[], ctx: { user: AuthUser }): Promise<ImportPlan>;
}

export function* eachRow(sheets: Sheet[]): Generator<{ s: string; r: Row; n: number }> {
  for (const sh of sheets) for (let i = 0; i < sh.rows.length; i++) yield { s: sh.name, r: sh.rows[i], n: sh.rowNos[i] };
}

/** Collects what a file would do, row by row, and the work to do it (run only on a real import). */
export function newPlan() {
  const results: RowResult[] = []; const items: PlanItem[] = []; const summary: Record<string, any> = {};
  return {
    summary, results,
    err(sheet: string, row: number, label: string, message: string) { results.push({ row, sheet, status: 'error', label, message }); },
    warn(sheet: string, row: number, label: string, message: string) { results.push({ row, sheet, status: 'warning', label, message }); },
    ok(sheet: string, row: number, label: string, action: string, message: string | undefined, apply: PlanItem['apply'], status: 'ok' | 'warning' = 'ok') {
      const result: RowResult = { row, sheet, status, action, label, message }; results.push(result); items.push({ result, apply });
    },
    done(): ImportPlan { return { results, items, summary }; },
  };
}
