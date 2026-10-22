import { BiometricImportController } from '../modules/hr/biometric-import.controller';
import { BiometricImportService } from '../modules/hr/biometric-import.service';
import { ExitAccessController } from '../modules/hr/exit-access.controller';
import { ExitAccessService } from '../modules/hr/exit-access.service';
import { FacilityController } from '../modules/ops/facility.controller';
import { FacilityService } from '../modules/ops/facility.service';
import { SiteWorksController } from '../modules/ops/site-works.controller';
import { SiteWorksService } from '../modules/ops/site-works.service';
import { PeopleDemoService } from '../seed/people.seed';

export const controllers: any[] = [ExitAccessController, BiometricImportController, SiteWorksController, FacilityController];
export const providers: any[] = [ExitAccessService, BiometricImportService, SiteWorksService, FacilityService, PeopleDemoService];
