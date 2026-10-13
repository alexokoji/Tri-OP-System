import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DbService } from './db.service';

export async function migrate(db: DbService, dir = join(__dirname, 'migrations')): Promise<string[]> {
  await db.init();
  await db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`);
  const done = new Set((await db.system<{ name: string }>('SELECT name FROM schema_migrations')).rows.map((r) => r.name));
  const applied: string[] = [];
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
    if (done.has(file)) continue;
    await db.runAsSystem(async () => {
      await db.query('SELECT pg_advisory_xact_lock(727001)');
      await db.exec(readFileSync(join(dir, file), 'utf8'));
      await db.query('INSERT INTO schema_migrations (name) VALUES ($1)', [file]);
    });
    applied.push(file);
  }
  return applied;
}
