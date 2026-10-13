import 'reflect-metadata';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createApp } from './bootstrap';

/**
 * Serverless entry (Vercel). The app boots once per warm instance with the embedded demo database,
 * so preview data is per-instance and resets on cold start. Production uses DATABASE_URL (Postgres) instead.
 */
let ready: ReturnType<typeof createApp> | undefined;
export async function handler(req: IncomingMessage, res: ServerResponse) {
  ready ??= createApp({ seed: true, lazyJobs: true, logger: false }).then(async (app) => { await app.init(); return app; });
  const app = await ready;
  (app.getHttpAdapter().getInstance() as any)(req, res);
}
