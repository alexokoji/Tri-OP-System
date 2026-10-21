import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { cfg } from '../../config';
import { DbService } from '../../db/db.service';
import { seedInventoryDemo } from '../../seed/inventory.seed';
import { EstatePlansService } from './estate-plans.service';
import { InspectionsService } from './inspections.service';

/**
 * Two small background duties of the inventory area.
 *  - In demo mode, the first time a company's estates are read, the demo plans, prices, inspections and title documents are created
 *    (the same content as seedInventoryExt in src/seed/inventory.seed.ts, which does nothing when it is already there).
 *  - Inspection reminders run every few minutes on a server that stays up, and at most once every five minutes when people use a
 *    host that does not (they are also run when the inspection list is opened).
 */
@Injectable()
export class InventoryBackground implements OnApplicationBootstrap, OnModuleDestroy {
  private log = new Logger('InventoryJobs');
  private seeded = new Set<string>();
  private lastRun = new Map<string, number>();
  private timer?: NodeJS.Timeout;

  constructor(private db: DbService, private plans: EstatePlansService, private inspections: InspectionsService) {}

  onApplicationBootstrap() {
    if (process.env.JEST_WORKER_ID || process.env.INVENTORY_JOBS === 'off') return;
    this.timer = setInterval(() => this.tick().catch((e) => this.log.error(e?.stack || String(e))), 5 * 60_000);
    this.timer.unref?.();
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }

  async tick() {
    for (const c of (await this.db.system<{ id: string }>(`SELECT id FROM companies`)).rows) {
      await this.db.runInTenant(c.id, undefined, () => this.inspections.runReminders());
    }
  }

  /** Call inside a request. Demo mode only; skipped when INVENTORY_DEMO_DATA=off. */
  async ensureDemo() {
    if (!cfg.demoMode || process.env.INVENTORY_DEMO_DATA === 'off') return;
    const id = this.db.companyId;
    if (this.seeded.has(id)) return;
    this.seeded.add(id);
    const r = await this.db.attempt(() => seedInventoryDemo(this.db, this.plans));
    if (!r.ok) { this.seeded.delete(id); this.log.warn(`Demo inventory content could not be created: ${r.error?.message}`); }
  }

  /** Call inside a request: runs the reminders unless they ran for this company in the last five minutes. */
  async remindersIfDue() {
    const id = this.db.companyId;
    if (Date.now() - (this.lastRun.get(id) ?? 0) < 5 * 60_000) return;
    this.lastRun.set(id, Date.now());
    await this.inspections.runReminders();
  }
}
