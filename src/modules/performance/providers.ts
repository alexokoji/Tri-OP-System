import { DbService } from '../../db/db.service';

export type Components = Map<string, { num: number; den: number | null }>;
export interface Provider {
  label: string;
  unit: 'count' | 'kobo' | 'percent' | 'minutes' | 'hours' | 'score';
  mode: 'sum' | 'percent' | 'avg';
  /** One query for everyone at once: per-person components, so scorecards for many people cost the same as for one. */
  run(db: DbService, users: string[], from: string, to: string): Promise<Components>;
}

async function q(db: DbService, sql: string, users: string[], from: string, to: string, hasDen = false): Promise<Components> {
  const rows = await db.rows<{ u: string; num: number; den?: number }>(sql, [users, from, to]);
  return new Map(rows.filter((r) => r.u).map((r) => [r.u, { num: Number(r.num ?? 0), den: hasDen ? Number(r.den ?? 0) : null }]));
}

/**
 * Where actuals come from. Each provider reads another module's data, so nobody types in a figure that the system already knows.
 * A KPI with no provider is entered by hand (see kpi_manual_actuals).
 */
export const PROVIDERS: Record<string, Provider> = {
  sales_value: { label: 'Value of sales made (₦, in kobo)', unit: 'kobo', mode: 'sum',
    run: (db, u, f, t) => q(db, `SELECT officer_id AS u, sum(price_kobo) AS num FROM sales WHERE officer_id = ANY($1::uuid[]) AND created_at::date BETWEEN $2::date AND $3::date AND status <> 'cancelled' GROUP BY officer_id`, u, f, t) },
  sales_count: { label: 'Number of sales made', unit: 'count', mode: 'sum',
    run: (db, u, f, t) => q(db, `SELECT officer_id AS u, count(*) AS num FROM sales WHERE officer_id = ANY($1::uuid[]) AND created_at::date BETWEEN $2::date AND $3::date AND status <> 'cancelled' GROUP BY officer_id`, u, f, t) },
  lead_conversion: { label: 'Leads created in the period that were won', unit: 'percent', mode: 'percent',
    run: (db, u, f, t) => q(db, `SELECT assigned_to AS u, count(*) FILTER (WHERE stage_key = 'won') AS num, count(*) AS den FROM leads WHERE assigned_to = ANY($1::uuid[]) AND created_at::date BETWEEN $2::date AND $3::date GROUP BY assigned_to`, u, f, t, true) },
  followups_overdue: { label: 'Open leads whose follow-up is overdue (now)', unit: 'count', mode: 'sum',
    run: (db, u, f, t) => q(db, `SELECT assigned_to AS u, count(*) AS num FROM leads WHERE assigned_to = ANY($1::uuid[]) AND stage_key NOT IN ('won','lost') AND next_followup_at < now() AND $2::date IS NOT NULL AND $3::date IS NOT NULL GROUP BY assigned_to`, u, f, t) },
  collections_confirmed: { label: 'Client payments confirmed on own sales (₦, in kobo)', unit: 'kobo', mode: 'sum',
    run: (db, u, f, t) => q(db, `SELECT s.officer_id AS u, sum(cp.amount_kobo) AS num FROM client_payments cp JOIN sales s ON s.id = cp.sale_id WHERE s.officer_id = ANY($1::uuid[]) AND cp.status = 'confirmed' AND cp.confirmed_at::date BETWEEN $2::date AND $3::date GROUP BY s.officer_id`, u, f, t) },
  task_on_time: { label: 'Tasks completed by their due date', unit: 'percent', mode: 'percent',
    run: (db, u, f, t) => q(db, `SELECT assignee_id AS u, count(*) FILTER (WHERE completed_at <= due_at) AS num, count(*) AS den FROM tasks WHERE assignee_id = ANY($1::uuid[]) AND deleted_at IS NULL AND status = 'done' AND due_at IS NOT NULL AND completed_at::date BETWEEN $2::date AND $3::date GROUP BY assignee_id`, u, f, t, true) },
  tasks_completed: { label: 'Tasks completed', unit: 'count', mode: 'sum',
    run: (db, u, f, t) => q(db, `SELECT assignee_id AS u, count(*) AS num FROM tasks WHERE assignee_id = ANY($1::uuid[]) AND deleted_at IS NULL AND status = 'done' AND completed_at::date BETWEEN $2::date AND $3::date GROUP BY assignee_id`, u, f, t) },
  overdue_tasks: { label: 'Open tasks that are overdue (now)', unit: 'count', mode: 'sum',
    run: (db, u, f, t) => q(db, `SELECT assignee_id AS u, count(*) AS num FROM tasks WHERE assignee_id = ANY($1::uuid[]) AND deleted_at IS NULL AND status IN ('open','in_progress','in_review','blocked') AND due_at < now() AND $2::date IS NOT NULL AND $3::date IS NOT NULL GROUP BY assignee_id`, u, f, t) },
  attendance_punctuality: { label: 'Working days clocked in on time', unit: 'percent', mode: 'percent',
    run: (db, u, f, t) => q(db, `SELECT user_id AS u, count(*) FILTER (WHERE late_minutes = 0) AS num, count(*) AS den FROM attendance_entries WHERE user_id = ANY($1::uuid[]) AND work_date BETWEEN $2::date AND $3::date GROUP BY user_id`, u, f, t, true) },
  tickets_resolved: { label: 'Tickets resolved', unit: 'count', mode: 'sum',
    run: (db, u, f, t) => q(db, `SELECT owner_id AS u, count(*) AS num FROM tickets WHERE owner_id = ANY($1::uuid[]) AND resolved_at::date BETWEEN $2::date AND $3::date GROUP BY owner_id`, u, f, t) },
  ticket_sla: { label: 'Resolved tickets that met their SLA', unit: 'percent', mode: 'percent',
    run: (db, u, f, t) => q(db, `SELECT owner_id AS u, count(*) FILTER (WHERE NOT breached_first_response AND NOT breached_resolution) AS num, count(*) AS den FROM tickets WHERE owner_id = ANY($1::uuid[]) AND resolved_at::date BETWEEN $2::date AND $3::date GROUP BY owner_id`, u, f, t, true) },
  csat: { label: 'Average client satisfaction score (1-5)', unit: 'score', mode: 'avg',
    run: (db, u, f, t) => q(db, `SELECT t.owner_id AS u, sum(c.score) AS num, count(c.score) AS den FROM csat_responses c JOIN tickets t ON t.id = c.ticket_id WHERE t.owner_id = ANY($1::uuid[]) AND c.score IS NOT NULL AND c.responded_at::date BETWEEN $2::date AND $3::date GROUP BY t.owner_id`, u, f, t, true) },
  first_response: { label: 'Average minutes to first response on tickets', unit: 'minutes', mode: 'avg',
    run: (db, u, f, t) => q(db, `SELECT owner_id AS u, sum(extract(epoch FROM (first_responded_at - created_at)) / 60) AS num, count(*) AS den FROM tickets WHERE owner_id = ANY($1::uuid[]) AND first_responded_at IS NOT NULL AND created_at::date BETWEEN $2::date AND $3::date GROUP BY owner_id`, u, f, t, true) },
  realtors_recruited: { label: 'Realtors registered', unit: 'count', mode: 'sum',
    run: (db, u, f, t) => q(db, `SELECT created_by AS u, count(*) AS num FROM realtors WHERE created_by = ANY($1::uuid[]) AND created_at::date BETWEEN $2::date AND $3::date GROUP BY created_by`, u, f, t) },
  realtor_conversion: { label: 'Registered realtors who became Associates', unit: 'percent', mode: 'percent',
    run: (db, u, f, t) => q(db, `SELECT created_by AS u, count(*) FILTER (WHERE inducted_at IS NOT NULL OR stage IN ('inducted','maverick')) AS num, count(*) AS den FROM realtors WHERE created_by = ANY($1::uuid[]) AND created_at::date BETWEEN $2::date AND $3::date GROUP BY created_by`, u, f, t, true) },
  lnd_attendance: { label: 'Training sessions attended (late counts half; excused left out)', unit: 'percent', mode: 'percent',
    run: (db, u, f, t) => q(db, `SELECT p.user_id AS u, sum(CASE p.attendance WHEN 'present' THEN 1 WHEN 'late' THEN 0.5 ELSE 0 END) AS num, count(*) AS den FROM lnd_participants p JOIN lnd_sessions s ON s.id = p.session_id WHERE p.user_id = ANY($1::uuid[]) AND p.attendance IS NOT NULL AND p.attendance <> 'excused' AND s.starts_at::date BETWEEN $2::date AND $3::date GROUP BY p.user_id`, u, f, t, true) },
  lnd_score: { label: 'Average mark on marked assessments and assignments', unit: 'percent', mode: 'avg',
    run: (db, u, f, t) => q(db, `SELECT x.u, sum(x.pct) AS num, count(*) AS den FROM (
        SELECT user_id AS u, score / nullif(max_score, 0) * 100 AS pct FROM lnd_attempts WHERE user_id = ANY($1::uuid[]) AND status = 'graded' AND submitted_at::date BETWEEN $2::date AND $3::date
        UNION ALL
        SELECT s.user_id AS u, s.score / nullif(a.max_score, 0) * 100 AS pct FROM lnd_submissions s JOIN lnd_assignments a ON a.id = s.assignment_id WHERE s.user_id = ANY($1::uuid[]) AND s.status = 'graded' AND s.graded_at::date BETWEEN $2::date AND $3::date
      ) x WHERE x.pct IS NOT NULL GROUP BY x.u`, u, f, t, true) },
  time_logged: { label: 'Hours logged on tasks and projects', unit: 'hours', mode: 'sum',
    run: (db, u, f, t) => q(db, `SELECT user_id AS u, sum(minutes) / 60.0 AS num FROM time_entries WHERE user_id = ANY($1::uuid[]) AND minutes IS NOT NULL AND work_date BETWEEN $2::date AND $3::date GROUP BY user_id`, u, f, t) },
};

export interface DefaultKpi { key: string; name: string; description: string; provider: string | null; unit: Provider['unit']; direction: 'higher_better' | 'lower_better'; kind: 'cumulative' | 'rate' | 'snapshot'; green_pct?: number; amber_pct?: number }

const K = (key: string, name: string, provider: string | null, kind: DefaultKpi['kind'], direction: DefaultKpi['direction'] = 'higher_better', unit?: Provider['unit'], description = ''): DefaultKpi =>
  ({ key, name, description: description || (provider ? PROVIDERS[provider].label : ''), provider, unit: unit ?? PROVIDERS[provider!].unit, direction, kind });

export const DEFAULT_KPIS: DefaultKpi[] = [
  K('sales_value', 'Sales value', 'sales_value', 'cumulative'),
  K('sales_count', 'Number of sales', 'sales_count', 'cumulative'),
  K('lead_conversion', 'Lead conversion', 'lead_conversion', 'rate'),
  K('followups_overdue', 'Overdue lead follow-ups', 'followups_overdue', 'snapshot', 'lower_better'),
  K('collections_confirmed', 'Collections confirmed', 'collections_confirmed', 'cumulative'),
  K('task_on_time', 'Tasks completed on time', 'task_on_time', 'rate'),
  K('tasks_completed', 'Tasks completed', 'tasks_completed', 'cumulative'),
  K('overdue_tasks', 'Overdue tasks', 'overdue_tasks', 'snapshot', 'lower_better'),
  K('attendance_punctuality', 'Punctuality', 'attendance_punctuality', 'rate'),
  K('tickets_resolved', 'Tickets resolved', 'tickets_resolved', 'cumulative'),
  K('ticket_sla', 'Tickets resolved within SLA', 'ticket_sla', 'rate'),
  { ...K('csat', 'Client satisfaction', 'csat', 'rate'), green_pct: 100, amber_pct: 90 },
  K('first_response', 'Time to first response', 'first_response', 'rate', 'lower_better'),
  K('realtors_recruited', 'Realtors recruited', 'realtors_recruited', 'cumulative'),
  K('realtor_conversion', 'Realtor conversion to Associate', 'realtor_conversion', 'rate'),
  K('time_logged', 'Hours logged', 'time_logged', 'cumulative'),
  K('training_attendance', 'Training attendance', 'lnd_attendance', 'rate'),
  K('training_score', 'Training results', 'lnd_score', 'rate'),
  K('training_completion', 'Training completion', null, 'rate', 'higher_better', 'percent', 'Entered by hand: for example completion of an external or online course'),
];

/** [kpi key, role key ('*' = everyone), weight, default target] */
export const DEFAULT_KPI_ASSIGNMENTS: [string, string, number, number | null][] = [
  ['attendance_punctuality', '*', 1, 90], ['task_on_time', '*', 1, 85], ['overdue_tasks', '*', 1, 3],
  ['sales_value', 'sales_executive', 3, null], ['sales_count', 'sales_executive', 2, null], ['lead_conversion', 'sales_executive', 2, 20], ['followups_overdue', 'sales_executive', 1, 5],
  ['sales_value', 'sales_manager', 3, null], ['lead_conversion', 'sales_manager', 2, 20], ['followups_overdue', 'sales_manager', 1, 10], ['collections_confirmed', 'sales_manager', 2, null],
  ['tasks_completed', 'finance_officer', 1, 20], ['tasks_completed', 'property_manager', 1, 15],
  ['tickets_resolved', 'customer_experience', 2, 20], ['ticket_sla', 'customer_experience', 3, 90], ['csat', 'customer_experience', 2, 4.5], ['first_response', 'customer_experience', 1, 240],
  ['ticket_sla', 'customer_experience_lead', 3, 90], ['csat', 'customer_experience_lead', 2, 4.5],
  ['realtors_recruited', 'realtors_development', 3, 15], ['realtor_conversion', 'realtors_development', 2, 30], ['realtors_recruited', 'tarp_admin', 2, 10], ['realtor_conversion', 'tarp_admin', 1, 30],
  ['training_completion', '*', 1, 80], ['training_attendance', '*', 1, 80], ['training_score', '*', 1, 60],
];
