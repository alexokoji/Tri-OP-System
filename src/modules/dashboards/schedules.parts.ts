import { SchedulesController } from './schedules.controller';
import { SchedulesService } from './schedules.service';

/** The scheduled-reports (DSH-05) controller and service, listed here so ext/platform.ts can register them. */
export const DashboardsSchedulesModuleParts = { controllers: [SchedulesController] as any[], providers: [SchedulesService] as any[] };
