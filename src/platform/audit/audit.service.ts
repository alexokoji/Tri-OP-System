import { Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { DbService } from '../../db/db.service';

export interface AuditEntry {
  action: string; entity: string; entityId?: string | null;
  before?: unknown; after?: unknown; meta?: Record<string, unknown>;
}

/** Append-only, hash-chained audit log (per company). Written in the same transaction as the change it records. */
@Injectable()
export class AuditService {
  private listeners: ((e: AuditEntry) => Promise<void>)[] = [];
  constructor(private db: DbService) {}

  /** Other services follow what is recorded (outgoing webhooks do). A listener runs in the same transaction; its own failure never stops the change. */
  onRecord(fn: (e: AuditEntry) => Promise<void>) { this.listeners.push(fn); }

  /** Key-sorted JSON so the digest survives jsonb's key reordering. */
  private stable(v: any): any {
    if (Array.isArray(v)) return v.map((x) => this.stable(x));
    if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().filter((k) => v[k] !== undefined).map((k) => [k, this.stable(v[k])]));
    return v;
  }

  private digest(prev: string, e: AuditEntry, companyId: string, actor: string | null, at: string) {
    return createHash('sha256').update(JSON.stringify(this.stable(JSON.parse(JSON.stringify([prev, companyId, actor, e.action, e.entity, e.entityId ?? null, e.before ?? null, e.after ?? null, e.meta ?? null, at]))))).digest('hex');
  }

  async record(e: AuditEntry): Promise<void> {
    const companyId = this.db.companyId;
    const actor = this.db.userId || null;
    await this.db.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [companyId]);
    const last = await this.db.one<{ hash: string }>(`SELECT hash FROM audit_log WHERE company_id = $1 ORDER BY id DESC LIMIT 1`, [companyId]);
    const prev = last?.hash ?? 'GENESIS';
    const at = new Date().toISOString();
    const hash = this.digest(prev, e, companyId, actor, at);
    await this.db.query(
      `INSERT INTO audit_log (company_id, actor_id, action, entity, entity_id, before, after, meta, at, prev_hash, hash)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [companyId, actor, e.action, e.entity, e.entityId ?? null,
        e.before === undefined ? null : JSON.stringify(e.before), e.after === undefined ? null : JSON.stringify(e.after),
        e.meta ? JSON.stringify(e.meta) : null, at, prev, hash]);
    for (const l of this.listeners) await l(e);
  }

  /** Re-computes the chain; returns the first broken entry id, or null when intact. */
  async verifyChain(): Promise<{ intact: boolean; checked: number; brokenAt: number | null }> {
    const companyId = this.db.companyId;
    const rows = await this.db.rows(`SELECT * FROM audit_log WHERE company_id = $1 ORDER BY id`, [companyId]);
    let prev = 'GENESIS';
    for (const r of rows) {
      const h = this.digest(prev, { action: r.action, entity: r.entity, entityId: r.entity_id, before: r.before, after: r.after, meta: r.meta },
        r.company_id, r.actor_id, new Date(r.at).toISOString());
      if (r.prev_hash !== prev || r.hash !== h) return { intact: false, checked: rows.length, brokenAt: Number(r.id) };
      prev = r.hash;
    }
    return { intact: true, checked: rows.length, brokenAt: null };
  }
}
