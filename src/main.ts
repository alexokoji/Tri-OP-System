import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { cfg } from './config';
import { createApp } from './bootstrap';

async function main() {
  const app = await createApp({ seed: true, startJobs: true });
  await app.listen(cfg.port, '0.0.0.0');
  new Logger('Tri-OP').log(`Listening on :${cfg.port}${cfg.demoMode ? ' (demo mode)' : ''} · docs at /docs`);
}
main().catch((e) => { console.error(e); process.exit(1); });
