import { INestApplication } from '@nestjs/common';
import { DbService } from '../db/db.service';
import { EstatePlansService } from '../modules/inventory/estate-plans.service';

/**
 * Demo content for the inventory area: payment plans and prices as Tri-Pay would have synced them, a handful of site inspections,
 * and title documents at different stages. Synthetic only. Idempotent: every part checks what already exists.
 * Runs inside a company's tenant context (db.runInTenant).
 */
export async function seedInventoryDemo(db: DbService, plans: EstatePlansService): Promise<void> {
  const estates = await db.rows<{ id: string; code: string }>(`SELECT id, code FROM estates ORDER BY code`);
  for (const e of estates) {
    if (await db.one(`SELECT 1 FROM estate_plans WHERE estate_id = $1 LIMIT 1`, [e.id])) continue;
    await plans.syncPlans({ estate_ref: e.id, plans: [
      { plan_ref: `TP-${e.code}-OUT`, name: 'Outright payment', months: 0, deposit_pct: 0, uplift_pct: 0 },
      { plan_ref: `TP-${e.code}-3M`, name: '3-month plan', months: 3, deposit_pct: 50, uplift_pct: 0 },
      { plan_ref: `TP-${e.code}-6M`, name: '6-month plan', months: 6, deposit_pct: 40, uplift_pct: 5 },
      { plan_ref: `TP-${e.code}-12M`, name: '12-month plan', months: 12, deposit_pct: 30, uplift_pct: 10 },
    ] });
    const sizes = await db.rows<{ size: number; price: number }>(`SELECT size_sqm AS size, max(price_kobo) AS price FROM plots WHERE estate_id = $1 GROUP BY size_sqm ORDER BY size_sqm`, [e.id]);
    if (sizes.length) await plans.syncPrices({ estate_ref: e.id, prices: sizes.map((s) => ({ size_sqm: Number(s.size), price_kobo: Number(s.price) })) });
  }

  // Site inspections booked from leads, with an officer each
  if (!(await db.one(`SELECT 1 FROM site_inspections LIMIT 1`))) {
    const officers = await db.rows<{ id: string }>(`SELECT u.id FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id WHERE r.key = 'sales_executive' AND u.status = 'active' ORDER BY u.email`);
    const leads = await db.rows<{ id: string; assigned_to: string | null; property_interest: string | null }>(
      `SELECT id, assigned_to, property_interest FROM leads WHERE deleted_at IS NULL AND stage_key NOT IN ('won','lost') ORDER BY created_at LIMIT 6`);
    const estateIds = estates.map((e) => e.id);
    const day = (n: number) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
    const plan: [number, string, string, string?][] = [[1, '10:00', 'scheduled'], [2, '11:30', 'scheduled'], [4, '14:00', 'scheduled'], [-3, '10:00', 'completed', 'Liked the corner plots and wants a 6-month plan.'], [-5, '09:30', 'cancelled']];
    for (const [i, [d, t, status, outcome]] of plan.entries()) {
      const lead = leads[i]; if (!lead) break;
      const officer = lead.assigned_to ?? officers[i % Math.max(officers.length, 1)]?.id ?? null;
      const estate = (await db.one<{ id: string }>(`SELECT id FROM estates WHERE name = $1`, [lead.property_interest ?? '']))?.id ?? estateIds[i % estateIds.length];
      await db.query(
        `INSERT INTO site_inspections (company_id, lead_id, estate_id, scheduled_date, scheduled_time, officer_id, status, result, outcome, cancel_reason, completed_at, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10, CASE WHEN $7 = 'completed' THEN now() - interval '3 days' END, $6)`,
        [db.companyId, lead.id, estate, day(d), t, officer, status, status === 'completed' ? 'interested' : null, outcome ?? null, status === 'cancelled' ? 'Client asked to move to next month' : null]);
    }
  }

  // Title documents for plots that are already fully paid
  const paid = await db.rows<{ id: string }>(`SELECT id FROM plots WHERE status = 'fully_paid' ORDER BY plot_number`);
  for (const [i, p] of paid.entries()) {
    await db.query(`INSERT INTO plot_titles (company_id, plot_id, doc_type) SELECT $1, $2, d FROM unnest(ARRAY['survey','deed','cofo']) AS d ON CONFLICT (plot_id, doc_type) DO NOTHING`, [db.companyId, p.id]);
    if (i > 0) continue;
    const day = (n: number) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
    await db.query(`UPDATE plot_titles SET status = 'issued', issued_date = $2 WHERE plot_id = $1 AND doc_type = 'survey' AND status = 'pending'`, [p.id, day(-10)]);
    await db.query(`UPDATE plot_titles SET status = 'in_progress', expected_date = $2 WHERE plot_id = $1 AND doc_type = 'deed' AND status = 'pending'`, [p.id, day(14)]);
    await db.query(`UPDATE plot_titles SET expected_date = $2 WHERE plot_id = $1 AND doc_type = 'cofo' AND status = 'pending' AND expected_date IS NULL`, [p.id, day(45)]);
  }
}

/** Adds the inventory demo content to every company. Call once at the end of seedDemo (it is also created on first use in demo mode). */
export async function seedInventoryExt(app: INestApplication): Promise<void> {
  const db = app.get(DbService), plans = app.get(EstatePlansService);
  for (const c of (await db.system(`SELECT id FROM companies`)).rows) await db.runInTenant(c.id, undefined, () => seedInventoryDemo(db, plans));
}
