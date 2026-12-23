import { WebhooksService } from '../../modules/workspace/webhooks.service';
import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { DbService } from '../../db/db.service';
import { CrmService } from '../../modules/crm/crm.service';
import { FinanceService } from '../../modules/finance/finance.service';
import { RecurringEntriesService } from '../../modules/accounting/recurring.service';
import { RealtorsService } from '../../modules/realtors/realtors.service';
import { PerformanceService } from '../../modules/performance/performance.service';
import { ReportingService } from '../../modules/reporting/reporting.service';
import { LearningService } from '../../modules/learning/learning.service';
import { ChatService } from '../../modules/chat/chat.service';
import { FilesService } from '../files/files.service';
import { MessagingService } from '../messaging/messaging.service';
import { RecurringService } from '../../modules/ops/recurring.service';
import { TasksService } from '../../modules/ops/tasks.service';
import { CxService } from '../../modules/cx/cx.service';
import { AttendanceService } from '../../modules/hr/attendance.service';
import { HrService } from '../../modules/hr/hr.service';
import { InventoryService } from '../../modules/inventory/inventory.service';
import { OutboxService } from '../outbox/outbox.service';
import { WhatsappService } from '../channels/whatsapp.service';
import { TriPayPullService } from '../../integrations/tripay/tripay-pull.service';

/** Scheduled work: reservation expiry, stale-lead reassignment, collections follow-up, outbox relay. Safe to run repeatedly. */
@Injectable()
export class JobsService implements OnModuleDestroy {
  private log = new Logger('Jobs');
  private timer?: NodeJS.Timeout;
  private last = 0;
  private running = false;

  constructor(private db: DbService, private inventory: InventoryService, private crm: CrmService, private finance: FinanceService, private accRecurring: RecurringEntriesService, private realtors: RealtorsService, private performance: PerformanceService, private reporting: ReportingService, private learning: LearningService, private chat: ChatService, private files: FilesService, private messaging: MessagingService, private recurringTasks: RecurringService, private tasks: TasksService, private cx: CxService, private hr: HrService, private attendance: AttendanceService, private outbox: OutboxService, private whatsapp: WhatsappService, private webhooks: WebhooksService, private tripayPull: TriPayPullService) {}

  start(everyMs = 60_000) {
    this.timer = setInterval(() => this.tick().catch((e) => this.log.error(e?.stack || String(e))), everyMs);
    this.timer.unref?.();
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }

  /** For serverless hosts where timers don't survive between requests: runs at most once per interval. */
  async tickIfDue(minIntervalMs = 30_000) {
    if (Date.now() - this.last < minIntervalMs) return;
    await this.tick().catch((e) => this.log.error(e?.stack || String(e)));
  }

  async tick() {
    if (this.running) return { skipped: true };
    this.running = true;
    this.last = Date.now();
    try {
      const companies = (await this.db.system<{ id: string; settings: any }>(`SELECT id, settings FROM companies`)).rows;
      const result: Record<string, unknown> = {};
      for (const c of companies) {
        result[c.id] = await this.db.runInTenant(c.id, undefined, async () => ({
          reservations_expired: await this.inventory.expireReservations(),
          leads_reassigned: await this.crm.reassignStale(Number(c.settings?.stale_lead_hours ?? 24)),
          collections: await this.finance.runCollections(),
          accounting_recurring: await this.accRecurring.runJobs(),
          realtors: await this.realtors.runJobs(),
          performance: await this.performance.runAlerts(),
          reports: await this.reporting.runJobs(),
          learning: await this.learning.runJobs(),
          chat: await this.chat.runJobs(),
          files: await this.files.runJobs(),
          recurring: await this.recurringTasks.runJobs(),
          tasks: await this.tasks.runJobs(),
          cx: await this.cx.runJobs(),
          hr: await this.hr.runJobs(),
          attendance: await this.attendance.runJobs(),
          tripay_pull: await this.tripayPull.runJobs(),
        }));
      }
      result.outbox = await this.outbox.relayOnce();
      result.webhooks = await this.webhooks.relayOnce();
      result.messaging = await this.messaging.dispatchAll();
      result.whatsapp = await this.whatsapp.dispatchAll();
      return result;
    } finally {
      this.running = false;
    }
  }
}
