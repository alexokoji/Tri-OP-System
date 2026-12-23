import { Injectable, Logger } from '@nestjs/common';
import { createHmac } from 'node:crypto';
import { cfg } from '../../config';
import { DbService } from '../../db/db.service';

/** Port to Tri-Pay (or any downstream). The HTTP adapter is used when TRIPAY_BASE_URL is set; otherwise an in-memory mock. */
export interface DownstreamClient {
  deliver(topic: string, payload: unknown, idempotencyKey: string): Promise<Record<string, any> | null>;
}

@Injectable()
export class HttpTriPayClient implements DownstreamClient {
  async deliver(topic: string, payload: unknown, key: string) {
    const body = JSON.stringify({ topic, payload });
    const ts = String(Math.floor(Date.now() / 1000));
    const sig = createHmac('sha256', cfg.tripayWebhookSecret).update(`${ts}.${body}`).digest('hex');
    const res = await fetch(`${cfg.tripayBaseUrl.replace(/\/$/, '')}/v1/events`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': key, 'x-triop-timestamp': ts, 'x-triop-signature': sig, ...(cfg.tripayApiKey ? { authorization: `Bearer ${cfg.tripayApiKey}` } : {}) },
      body,
    });
    if (!res.ok) {
      const why: Record<number, string> = { 400: 'Tri-Pay rejected the message as invalid', 401: 'Tri-Pay refused the API key, signature or time (check the API key and the webhook secret)', 409: 'Tri-Pay could not match the realtor (they must be registered in Tri-Pay first)', 503: 'Tri-Pay is not available right now' };
      throw new Error(`Tri-Pay responded ${res.status}: ${why[res.status] ?? 'unexpected answer'}`);
    }
    // Tri-Pay may answer with a small JSON body (for a registered realtor: its own ID for them). Anything else, including an empty 204, is fine.
    try { const t = await res.text(); const j = t ? JSON.parse(t) : null; return j && typeof j === 'object' ? j : null; } catch { return null; }
  }
}

@Injectable()
export class MockTriPayClient implements DownstreamClient {
  readonly received: { topic: string; payload: any; key: string; at: string }[] = [];
  async deliver(topic: string, payload: unknown, key: string) {
    if (!this.received.some((r) => r.key === key)) this.received.push({ topic, payload, key, at: new Date().toISOString() });
    if (this.received.length > 500) this.received.shift();
    return null;
  }
}

@Injectable()
export class OutboxService {
  private log = new Logger('Outbox');
  constructor(private db: DbService, private http: HttpTriPayClient, private mock: MockTriPayClient) {}

  /** Call inside the business transaction so the message commits atomically with the change. */
  async enqueue(topic: string, payload: unknown, idempotencyKey: string) {
    await this.db.query(
      `INSERT INTO outbox (company_id, topic, payload, idempotency_key) VALUES ($1,$2,$3,$4) ON CONFLICT (idempotency_key) DO NOTHING`,
      [this.db.companyId, topic, JSON.stringify(payload), idempotencyKey]);
  }

  /** Code that must run when a message of a topic has been delivered (for example, saving the ID Tri-Pay answered with). */
  private sentHooks = new Map<string, (payload: any, answer: Record<string, any> | null) => Promise<void>>();
  /** Code that gets the message ready just before it is sent: it can bring the data up to date, or ask to wait (return { hold: 'why' }). */
  private prepHooks = new Map<string, (payload: any, row: any) => Promise<any | { hold: string }>>();
  onSent(topic: string, fn: (payload: any, answer: Record<string, any> | null) => Promise<void>) { this.sentHooks.set(topic, fn); }
  prepare(topic: string, fn: (payload: any, row: any) => Promise<any | { hold: string }>) { this.prepHooks.set(topic, fn); }

  private get client(): DownstreamClient { return cfg.tripayBaseUrl ? this.http : this.mock; }

  /** Delivers due messages with exponential backoff; marks as failed after 8 attempts. Safe to run concurrently. */
  async relayOnce(limit = 50): Promise<{ sent: number; failed: number }> {
    let sent = 0, failed = 0;
    await this.db.runAsSystem(async () => {
      const due = await this.db.rows(
        `SELECT * FROM outbox WHERE status = 'pending' AND next_attempt_at <= now() ORDER BY id LIMIT ${limit} FOR UPDATE SKIP LOCKED`);
      for (const m of due) {
        try {
          let payload = m.payload;
          const prep = this.prepHooks.get(m.topic);
          if (prep) {
            const p = await prep(payload, m);
            if (p && typeof p === 'object' && 'hold' in p) {
              // not ready yet: keep it, look again in two minutes, and do not count it as a failed attempt
              await this.db.query(`UPDATE outbox SET last_error = $2, next_attempt_at = now() + interval '2 minutes' WHERE id = $1`, [m.id, String(p.hold).slice(0, 500)]);
              continue;
            }
            payload = p;
          }
          const answer = await this.client.deliver(m.topic, payload, m.idempotency_key);
          await this.sentHooks.get(m.topic)?.(payload, answer);
          await this.db.query(`UPDATE outbox SET status = 'sent', sent_at = now(), attempts = attempts + 1, last_error = NULL WHERE id = $1`, [m.id]);
          sent++;
        } catch (e: any) {
          const attempts = m.attempts + 1;
          const dead = attempts >= 8;
          await this.db.query(
            `UPDATE outbox SET attempts = $2, last_error = $3, status = $4, next_attempt_at = now() + ($5 || ' seconds')::interval WHERE id = $1`,
            [m.id, attempts, String(e?.message ?? e).slice(0, 500), dead ? 'failed' : 'pending', String(Math.min(2 ** attempts * 5, 3600))]);
          if (dead) failed++;
          this.log.warn(`Outbox ${m.id} (${m.topic}) attempt ${attempts} failed: ${e?.message}`);
        }
      }
    });
    return { sent, failed };
  }
}
