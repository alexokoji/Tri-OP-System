import { Injectable, Logger } from '@nestjs/common';
import { cfg } from '../config';
import { DbService } from '../db/db.service';
import { DocumentsService } from '../platform/documents/documents.service';
import { nextRunAt } from '../modules/dashboards/reports.builder';

/**
 * Demo content for the platform screens: scheduled reports, a few issued letters, a duplicate client to merge and a deleted lead for the
 * recycle bin. It is made the first time a platform screen asks (once per company, demo mode only), so the main demo seed is untouched.
 * To make it at start-up instead, call `app.get(PlatformSeedService).ensureFor(companyId)` at the end of seedDemo().
 */
@Injectable()
export class PlatformSeedService {
  private log = new Logger('PlatformSeed');
  constructor(private db: DbService, private documents: DocumentsService) {}

  async ensureFor(companyId: string) { await this.db.runInTenant(companyId, undefined, () => this.ensure()); }

  async ensure() {
    if (!cfg.demoMode) return;
    const co = await this.db.one<any>(`SELECT settings FROM companies WHERE id = $1`, [this.db.companyId]);
    if ((co?.settings as any)?.platform_demo_seeded) return;
    await this.db.query(`UPDATE companies SET settings = settings || '{"platform_demo_seeded": true}'::jsonb WHERE id = $1`, [this.db.companyId]);
    const r = await this.db.attempt(() => this.seed());
    if (!r.ok) this.log.warn(`Platform demo data not created: ${(r.error as any)?.message}`);
  }

  private async seed() {
    const user = async (email: string) => (await this.db.one<{ id: string }>(`SELECT id FROM users WHERE email = $1`, [email]))?.id;
    const offset = 60;
    const [md, coo, ops, sm] = await Promise.all(['md@triconna.demo', 'coo@triconna.demo', 'opsdirector@triconna.demo', 'sales.manager@triconna.demo'].map(user));
    const add = async (name: string, key: string, s: { frequency: string; send_time: string; weekday?: number; recipients: (string | undefined)[]; active?: boolean }) => {
      const next = nextRunAt({ frequency: s.frequency, send_time: s.send_time, weekday: s.weekday ?? null }, new Date(), offset);
      await this.db.query(
        `INSERT INTO scheduled_reports (company_id, name, report_key, frequency, send_time, weekday, recipient_user_ids, active, next_run_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [this.db.companyId, name, key, s.frequency, s.send_time, s.weekday ?? null, JSON.stringify(s.recipients.filter(Boolean)), s.active ?? true, next.toISOString()]);
    };
    await add('Daily collections summary', 'collections_daily', { frequency: 'daily', send_time: '18:00', recipients: [md, coo] });
    await add('Weekly sales summary', 'sales_summary', { frequency: 'weekly', weekday: 1, send_time: '07:30', recipients: [md, coo, ops, sm] });
    await add('Month-end receivables', 'receivables_aging', { frequency: 'monthly', send_time: '09:00', recipients: [coo], active: false });
    await this.db.query(`UPDATE scheduled_reports SET day_of_month = 1 WHERE report_key = 'receivables_aging' AND frequency = 'monthly'`);

    // A few issued letters
    const sales = await this.db.rows<any>(`SELECT id FROM sales ORDER BY created_at LIMIT 3`);
    for (const [i, s] of sales.entries()) await this.documents.issue({ type: i === 1 ? 'allocation' : 'offer', sale_id: s.id }, null);

    // Two records for the same person (an old import left the second without a normalised phone), and a lead in the bin
    const dup = await this.db.one(`SELECT 1 FROM clients WHERE phone = '0803 555 0142'`);
    if (!dup) {
      await this.db.query(`INSERT INTO clients (company_id, name, phone, phone_norm, email) VALUES ($1,'Zainab Okonkwo','0803 555 0142','+2348035550142','zainab.okonkwo@example.com')`, [this.db.companyId]);
      await this.db.query(`INSERT INTO clients (company_id, name, phone, phone_norm) VALUES ($1,'Zainab Okonkwo','803-555-0142',NULL)`, [this.db.companyId]);
    }
    await this.db.query(
      `INSERT INTO leads (company_id, name, phone, source, stage_key, deleted_at, deleted_by) VALUES ($1,'Test enquiry (entered twice)','08030000001','manual','new', now() - interval '2 days', $2)`, [this.db.companyId, md ?? null]);
  }
}
