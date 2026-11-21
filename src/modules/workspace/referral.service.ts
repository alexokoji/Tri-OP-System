import { Injectable, Logger } from '@nestjs/common';
import { cfg } from '../../config';
import { DbService } from '../../db/db.service';

/**
 * Is this realtor referral code real? Tri-Pay owns referral codes (it creates them when a realtor becomes an Associate), so when TRIPAY_REFERRAL_URL is set
 * Tri-OP asks it: GET <url>?realtor-ref-code=<code>, answered { "is-valid": true|false }. If Tri-Pay cannot be reached, or answers in a shape we do not
 * recognise, Tri-OP falls back to its own copy of the realtor list (kept current by Tri-Pay's associate.created and realtor.stage_changed events).
 */
@Injectable()
export class ReferralService {
  private log = new Logger('Referral');
  constructor(private db: DbService) {}

  normalise(code: string) { return String(code ?? '').trim().toUpperCase(); }

  async check(raw: string): Promise<{ valid: boolean; code: string; checked_with: 'tri-pay' | 'tri-op' }> {
    const code = this.normalise(raw);
    if (!code || !/^[A-Z0-9_-]{3,40}$/.test(code)) return { valid: false, code, checked_with: 'tri-op' };
    if (cfg.tripayReferralUrl) {
      try {
        const url = new URL(cfg.tripayReferralUrl); url.searchParams.set('realtor-ref-code', code);
        const res = await fetch(url, { headers: { accept: 'application/json', ...(cfg.tripayApiKey ? { authorization: `Bearer ${cfg.tripayApiKey}` } : {}) }, signal: AbortSignal.timeout(5000) });
        if (res.ok) {
          const body: any = await res.json().catch(() => null);
          const v = body?.['is-valid'] ?? body?.is_valid ?? body?.isValid ?? body?.valid ?? body?.data?.['is-valid'] ?? body?.data?.is_valid ?? body?.data?.valid;
          if (typeof v === 'boolean') return { valid: v, code, checked_with: 'tri-pay' };
        }
        this.log.warn(`Tri-Pay's referral check answered ${res.status} or an unexpected shape; using Tri-OP's own list`);
      } catch (e: any) { this.log.warn(`Tri-Pay's referral check could not be reached (${e?.message}); using Tri-OP's own list`); }
    }
    const r = await this.db.one(`SELECT 1 FROM realtors WHERE referral_code = $1 AND stage IN ('inducted','maverick')`, [code]);
    return { valid: !!r, code, checked_with: 'tri-op' };
  }
}
