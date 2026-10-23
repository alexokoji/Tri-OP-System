import { INestApplication, Logger } from '@nestjs/common';
import { cfg } from '../config';
import { DbService } from '../db/db.service';
import { seedAccountingDemo } from './accounting.seed';
import { ChannelsSeed } from './channels.seed';
import { GrowthSeed } from './growth.seed';
import { seedInventoryExt } from './inventory.seed';
import { PlatformSeedService } from './platform.seed';
import { seedPeople } from './people.seed';

/**
 * Demo content for the areas added after the base seed (inventory plans, titles and inspections; finance extras; accounting; people;
 * platform; growth; channels). Each area seeds itself once, guarded by a flag in the company's settings, so this is safe to run on every
 * start and tops up an older demo database.
 *
 * It runs before the server accepts requests. Left to "the first screen that asks", two requests arriving together (a page loads several
 * lists at once) could both see "not seeded yet" and both insert, which a real PostgreSQL then refuses as a duplicate.
 */
export async function seedDemoExtras(app: INestApplication): Promise<void> {
  if (!cfg.demoMode) return;
  const log = new Logger('SeedExtras');
  const db = app.get(DbService);
  const companies = (await db.system(`SELECT id FROM companies WHERE code = 'TRC'`)).rows as { id: string }[];
  if (!companies.length) return;
  const steps: [string, () => Promise<unknown>][] = [
    ['inventory', () => seedInventoryExt(app)],
    ['accounting', () => seedAccountingDemo(app)],
    ['people', () => seedPeople(app)],
    ...companies.flatMap((c): [string, () => Promise<unknown>][] => [
      ['platform', () => app.get(PlatformSeedService).ensureFor(c.id)],
      ['growth', () => db.runInTenant(c.id, undefined, () => app.get(GrowthSeed).ensure())],
      ['channels', () => db.runInTenant(c.id, undefined, () => app.get(ChannelsSeed).ensure())],
    ]),
  ];
  for (const [name, run] of steps) {
    try { await run(); } catch (e: any) { log.warn(`${name} demo content was not created: ${e?.message ?? e}`); }
  }
}
