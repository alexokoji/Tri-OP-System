import { BadRequestException, HttpException, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import { DbService } from '../../db/db.service';
import { AuditService } from '../../platform/audit/audit.service';
import { AuthUser } from '../../platform/auth/auth.types';
import { hashPassword } from '../../platform/auth/password';

/** What an API key may do. Each key carries only the scopes it was given. */
export const API_SCOPES: { scope: string; label: string }[] = [
  { scope: 'inventory:read', label: 'Read estates, plots, prices and availability' },
  { scope: 'sales:read', label: 'Read sales, instalments and payments' },
  { scope: 'clients:read', label: 'Read clients' },
  { scope: 'realtors:read', label: 'Read realtors and their levels' },
  { scope: 'inspections:read', label: 'Look up an inspection code and read inspections' },
  { scope: 'inspections:write', label: 'Book inspections (website inspection form)' },
  { scope: 'clients:write', label: 'Register clients and upload their photo and ID (website client form)' },
  { scope: 'realtors:write', label: 'Send realtor applications (TARP form)' },
  { scope: 'sales:write', label: 'Create purchases from an inspection code (Tri-Pay)' },
  { scope: 'leads:write', label: 'Send leads (website forms)' },
  { scope: 'tickets:write', label: 'Open support tickets (website enquiry form)' },
];
const SCOPE_SET = new Set(API_SCOPES.map((s) => s.scope));
const RATE = () => Number(process.env.API_RATE_LIMIT || 300);                       // requests a minute for each key
const hits = new Map<string, number[]>();

export interface ApiContext { keyId: string; companyId: string; scopes: string[]; name: string; remaining: number }

@Injectable()
export class ApiKeysService {
  constructor(private db: DbService, private audit: AuditService) {}

  private shape(r: any) { const { key_hash, ...x } = r; return x; }
  private checkScopes(scopes: string[]) {
    if (!scopes.length) throw new BadRequestException('Choose at least one permission for the key');
    for (const s of scopes) if (!SCOPE_SET.has(s)) throw new BadRequestException(`Unknown permission "${s}"`);
    return [...new Set(scopes)];
  }

  async list() { return (await this.db.rows(`SELECT * FROM api_keys ORDER BY created_at DESC`)).map((r: any) => this.shape(r)); }

  /** Makes a key. The key itself is returned once; only its fingerprint is kept. */
  async create(input: { name: string; scopes: string[]; expires_in_days?: number }, user: AuthUser) {
    const scopes = this.checkScopes(input.scopes);
    const key = 'triop_live_' + randomBytes(24).toString('hex');
    const r = await this.db.one(
      `INSERT INTO api_keys (company_id, name, prefix, key_hash, scopes, created_by, expires_at) VALUES ($1,$2,$3,$4,$5,$6, CASE WHEN $7::int IS NULL THEN NULL ELSE now() + ($7 || ' days')::interval END) RETURNING *`,
      [this.db.companyId, input.name.trim(), key.slice(0, 15), createHash('sha256').update(key).digest('hex'), scopes, user.id, input.expires_in_days ?? null]);
    await this.audit.record({ action: 'api_key.created', entity: 'api_key', entityId: r!.id, after: { name: input.name, scopes, expires_in_days: input.expires_in_days ?? null } });
    return { ...this.shape(r), key };
  }

  async update(id: string, patch: { name?: string; scopes?: string[] }) {
    const before: any = await this.db.one(`SELECT * FROM api_keys WHERE id = $1 AND revoked_at IS NULL FOR UPDATE`, [id]);
    if (!before) throw new NotFoundException('API key not found');
    const scopes = patch.scopes ? this.checkScopes(patch.scopes) : before.scopes;
    const r = await this.db.one(`UPDATE api_keys SET name = $2, scopes = $3 WHERE id = $1 RETURNING *`, [id, patch.name?.trim() || before.name, scopes]);
    await this.audit.record({ action: 'api_key.updated', entity: 'api_key', entityId: id, before: { scopes: before.scopes }, after: { scopes } });
    return this.shape(r);
  }

  async revoke(id: string, user: AuthUser) {
    const r: any = await this.db.one(`UPDATE api_keys SET revoked_at = now(), revoked_by = $2 WHERE id = $1 AND revoked_at IS NULL RETURNING name`, [id, user.id]);
    if (!r) throw new NotFoundException('API key not found');
    await this.audit.record({ action: 'api_key.revoked', entity: 'api_key', entityId: id, meta: { name: r.name } });
    return { id, revoked: true };
  }

  /** The account integrations act as when they create records (so the audit trail says "Website / Tri-Pay integration"). One per company, never able to sign in. */
  async serviceActor(): Promise<AuthUser> {
    const email = 'integration@service.tri-op.invalid';
    let u: any = await this.db.one(`SELECT id, full_name, department_id FROM users WHERE email = $1`, [email]);
    if (!u) u = await this.db.one(`INSERT INTO users (company_id, email, full_name, password_hash, is_service) VALUES ($1,$2,'Integration (website and Tri-Pay)',$3,true) RETURNING id, full_name, department_id`, [this.db.companyId, email, await hashPassword(randomBytes(24).toString('base64url') + 'aA1!')]);
    return { id: u.id, companyId: this.db.companyId, homeCompanyId: this.db.companyId, email, fullName: u.full_name, departmentId: u.department_id ?? null, roles: [], perms: {}, teamIds: [u.id], groupWide: false };
  }

  /** Checks the key, then runs the work inside the key's company (row security applies as for any user). A write can carry an Idempotency-Key. */
  async run<T>(auth: string | undefined, apiKey: string | undefined, scope: string, res: any, fn: (ctx: ApiContext) => Promise<T>, idem?: string): Promise<T> {
    const ctx = await this.authenticate(auth, apiKey, scope);
    res.setHeader('x-ratelimit-remaining', String(Math.max(0, ctx.remaining)));
    return this.db.runInTenant(ctx.companyId, undefined, async () => {
      if (!idem) return fn(ctx);
      const seen = await this.db.one(`SELECT status, body FROM api_idempotency WHERE key_id = $1 AND idem_key = $2`, [ctx.keyId, idem]);
      if (seen) { res.setHeader('idempotent-replay', 'true'); res.status(seen.status); return seen.body as T; }
      const out = await fn(ctx);
      await this.db.query(`INSERT INTO api_idempotency (key_id, company_id, idem_key, status, body) VALUES ($1,$2,$3,201,$4::jsonb) ON CONFLICT DO NOTHING`, [ctx.keyId, ctx.companyId, idem, JSON.stringify(out)]);
      return out;
    });
  }

  /** Who is calling? Looks the key up by its hash. Throws 401 for a missing, unknown, revoked or expired key, 403 for a missing scope, 429 past the rate limit. */
  async authenticate(header: string | undefined, apiKeyHeader: string | undefined, scope: string | null): Promise<ApiContext> {
    const raw = (apiKeyHeader || (header?.startsWith('Bearer ') ? header.slice(7) : '') || '').trim();
    if (!raw.startsWith('triop_')) throw new UnauthorizedException('Send your API key as "Authorization: Bearer <key>" or in the x-api-key header');
    const k: any = (await this.db.system(`SELECT * FROM api_keys WHERE key_hash = $1`, [createHash('sha256').update(raw).digest('hex')])).rows[0];
    if (!k || k.revoked_at || (k.expires_at && new Date(k.expires_at) < new Date())) throw new UnauthorizedException('This API key is not valid');
    if (scope && !k.scopes.includes(scope)) throw new HttpException(`This API key does not have the "${scope}" permission`, 403);
    const now = Date.now(); const recent = (hits.get(k.id) ?? []).filter((t) => now - t < 60_000);
    if (recent.length >= RATE()) throw new HttpException(`Too many requests: this key may make ${RATE()} a minute`, 429);
    hits.set(k.id, [...recent, now]);
    await this.db.system(`UPDATE api_keys SET last_used_at = now(), use_count = use_count + 1 WHERE id = $1`, [k.id]);
    return { keyId: k.id, companyId: k.company_id, scopes: k.scopes, name: k.name, remaining: RATE() - recent.length - 1 };
  }
}
