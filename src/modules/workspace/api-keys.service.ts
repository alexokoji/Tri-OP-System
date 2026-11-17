import { BadRequestException, HttpException, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { createHash, randomBytes } from 'node:crypto';
import { DbService } from '../../db/db.service';
import { AuditService } from '../../platform/audit/audit.service';
import { AuthUser } from '../../platform/auth/auth.types';

/** What an API key may do. Each key carries only the scopes it was given. */
export const API_SCOPES: { scope: string; label: string }[] = [
  { scope: 'inventory:read', label: 'Read estates, plots, prices and availability' },
  { scope: 'sales:read', label: 'Read sales, instalments and payments' },
  { scope: 'clients:read', label: 'Read clients' },
  { scope: 'realtors:read', label: 'Read realtors and their levels' },
  { scope: 'leads:write', label: 'Send leads (website forms)' },
  { scope: 'tickets:write', label: 'Open support tickets' },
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
