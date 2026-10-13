import { Injectable, OnModuleDestroy } from '@nestjs/common';
import { AsyncLocalStorage } from 'node:async_hooks';
import { cfg } from '../config';

export interface QueryResult<T = any> { rows: T[]; rowCount: number }
export interface Conn {
  query<T = any>(sql: string, params?: any[]): Promise<QueryResult<T>>;
  exec(sql: string): Promise<void>;
}
interface Driver extends Conn {
  transaction<T>(fn: (c: Conn) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

// Money columns are bigint kobo (< 2^53 for any realistic amount); dates stay as 'YYYY-MM-DD'.
const PG_PARSERS = { 20: (v: string) => Number(v), 1700: (v: string) => Number(v), 1082: (v: string) => v };

async function createPgliteDriver(dataDir?: string): Promise<Driver> {
  const { PGlite } = await import('@electric-sql/pglite');
  const db = new PGlite(dataDir, { parsers: PG_PARSERS as any });
  await db.waitReady;
  const wrap = (c: any): Conn => ({
    query: async (sql, params) => {
      const r = await c.query(sql, params);
      // PGlite ignores custom parsers for DATE and NUMERIC; normalise so both drivers return the same shapes
      // ('YYYY-MM-DD' strings and JS numbers).
      const fields: { name: string; dataTypeID: number }[] = r.fields ?? [];
      const dateCols = fields.filter((f) => f.dataTypeID === 1082).map((f) => f.name);
      const numCols = fields.filter((f) => f.dataTypeID === 1700).map((f) => f.name);
      if (dateCols.length || numCols.length) {
        for (const row of r.rows as any[]) {
          for (const k of dateCols) if (row[k] instanceof Date) row[k] = row[k].toISOString().slice(0, 10);
          for (const k of numCols) if (typeof row[k] === 'string') row[k] = Number(row[k]);
        }
      }
      return { rows: r.rows as any[], rowCount: Math.max(r.affectedRows ?? 0, r.rows.length) };
    },
    exec: async (sql) => { await c.exec(sql); },
  });
  return {
    ...wrap(db),
    transaction: (fn) => db.transaction((tx) => fn(wrap(tx))),
    close: () => db.close(),
  };
}

async function createPgDriver(url: string): Promise<Driver> {
  const pg = await import('pg');
  const types = pg.types;
  for (const [oid, parse] of Object.entries(PG_PARSERS)) types.setTypeParser(Number(oid), parse as any);
  const pool = new pg.Pool({ connectionString: url, max: Number(process.env.DB_POOL_MAX || 10) });
  const wrap = (c: any): Conn => ({
    query: async (sql, params) => {
      const r = await c.query(sql, params);
      return { rows: r.rows, rowCount: r.rowCount ?? 0 };
    },
    exec: async (sql) => { await c.query(sql); },
  });
  return {
    ...wrap(pool),
    async transaction(fn) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const out = await fn(wrap(client));
        await client.query('COMMIT');
        return out;
      } catch (e) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw e;
      } finally {
        client.release();
      }
    },
    close: () => pool.end(),
  };
}

interface Store { conn: Conn; companyId?: string; userId?: string }

/**
 * Database access. Every request runs in one transaction bound to a tenant:
 * `SET LOCAL ROLE triop_app` makes Postgres row-level security apply, and `app.company_id`
 * selects the tenant. Without a tenant the policies match nothing (fail closed).
 * System work (login, webhook intake, schedulers) uses `runAsSystem`.
 */
@Injectable()
export class DbService implements OnModuleDestroy {
  private driver!: Driver;
  private als = new AsyncLocalStorage<Store>();
  private ready?: Promise<void>;

  /** Uses DATABASE_URL (Postgres) if set, otherwise an embedded PGlite database. */
  init(): Promise<void> {
    this.ready ??= (async () => {
      this.driver = cfg.databaseUrl
        ? await createPgDriver(cfg.databaseUrl)
        : await createPgliteDriver(process.env.PGLITE_DIR || undefined);
    })();
    return this.ready;
  }

  get isEmbedded() { return !cfg.databaseUrl; }

  async onModuleDestroy() { await this.driver?.close(); }

  private get store() { return this.als.getStore(); }
  get companyId(): string {
    const id = this.store?.companyId;
    if (!id) throw new Error('No tenant context');
    return id;
  }
  get userId(): string | undefined { return this.store?.userId; }

  /** Runs on the current transaction if there is one, else standalone as the system user. */
  query<T = any>(sql: string, params: any[] = []): Promise<QueryResult<T>> {
    return (this.store?.conn ?? this.driver).query<T>(sql, params);
  }
  async rows<T = any>(sql: string, params: any[] = []): Promise<T[]> { return (await this.query<T>(sql, params)).rows; }
  async one<T = any>(sql: string, params: any[] = []): Promise<T | undefined> { return (await this.query<T>(sql, params)).rows[0]; }

  async runInTenant<T>(companyId: string, userId: string | undefined, fn: () => Promise<T>): Promise<T> {
    await this.init();
    return this.driver.transaction(async (conn) => {
      await conn.query(`SELECT set_config('app.company_id', $1, true), set_config('app.user_id', $2, true)`, [companyId, userId ?? '']);
      await conn.query('SET LOCAL ROLE triop_app');
      return this.als.run({ conn, companyId, userId }, fn);
    });
  }

  async runAsSystem<T>(fn: () => Promise<T>): Promise<T> {
    await this.init();
    return this.driver.transaction((conn) => this.als.run({ conn }, fn));
  }

  /** Standalone system query (no transaction), for auth lookups. */
  async system<T = any>(sql: string, params: any[] = []): Promise<QueryResult<T>> {
    await this.init();
    return this.driver.query<T>(sql, params);
  }

  /** Lets a caller recover from an expected constraint error without aborting the whole transaction. */
  async attempt<T>(fn: () => Promise<T>): Promise<{ ok: true; value: T } | { ok: false; error: any }> {
    await this.query('SAVEPOINT attempt');
    try {
      const value = await fn();
      await this.query('RELEASE SAVEPOINT attempt');
      return { ok: true, value };
    } catch (error) {
      await this.query('ROLLBACK TO SAVEPOINT attempt');
      return { ok: false, error };
    }
  }

  async exec(sql: string) { await this.init(); await (this.store?.conn ?? this.driver).exec(sql); }
}
