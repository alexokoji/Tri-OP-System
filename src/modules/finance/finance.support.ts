import { DbService } from '../../db/db.service';

/** Makes sure the company has an approval chain for a document type that this area introduces (chains are data, one set per company). */
export async function ensureChain(db: DbService, docType: string, steps: { name: string; role?: string; line_manager?: boolean }[]) {
  const have = await db.one(`SELECT 1 AS x FROM approval_chains WHERE doc_type = $1 AND active LIMIT 1`, [docType]);
  if (!have) await db.query(`INSERT INTO approval_chains (company_id, doc_type, min_amount_kobo, max_amount_kobo, steps) VALUES ($1,$2,0,NULL,$3)`, [db.companyId, docType, JSON.stringify(steps)]);
}

export async function companyConfig(db: DbService): Promise<{ name: string; fy_start_month: number; settings: Record<string, any> }> {
  const c = await db.one(`SELECT name, fy_start_month, settings FROM companies WHERE id = $1`, [db.companyId]);
  return { name: c?.name ?? 'Tri-OP', fy_start_month: c?.fy_start_month ?? 7, settings: c?.settings ?? {} };
}

/** Rates and thresholds that the admin console edits live in company settings; these are the names this area reads, with the defaults. */
export function vatRatePct(settings: Record<string, any>): number { const v = Number(settings.vat_rate); return Number.isFinite(v) && v >= 0 ? v : 7.5; }
export function followupHours(settings: Record<string, any>): number { const v = Number(settings.followup_hours); return Number.isFinite(v) && v > 0 ? v : 48; }

/** Start and end date of a financial year named by the year it ends in. */
export function fyRange(fy: number, startMonth: number): { start: string; end: string } {
  const y = startMonth === 1 ? fy : fy - 1;
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  return { start: iso(new Date(Date.UTC(y, startMonth - 1, 1))), end: iso(new Date(Date.UTC(y + 1, startMonth - 1, 0))) };
}

export const addDaysIso = (date: string, n: number) => new Date(new Date(date + 'T00:00:00Z').getTime() + n * 864e5).toISOString().slice(0, 10);
export const daysBetween = (from: string, to: string) => Math.round((new Date(to + 'T00:00:00Z').getTime() - new Date(from + 'T00:00:00Z').getTime()) / 864e5);
