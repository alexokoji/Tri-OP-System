import { ConflictException, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { DbService } from '../../db/db.service';
import { AuditService } from '../../platform/audit/audit.service';
import { AuthUser } from '../../platform/auth/auth.types';
import { BankService } from './bank.service';

export interface BankRuleInput {
  name: string; bank_account_id?: string | null; direction?: 'in' | 'out' | 'any'; match_type?: 'contains' | 'starts_with' | 'equals'; match_text: string;
  min_kobo?: number | null; max_kobo?: number | null; action?: 'entry' | 'transfer'; account_code: string; memo?: string | null; auto_apply?: boolean; active?: boolean; priority?: number;
}

/**
 * Bank rules (the QuickBooks way): a statement line whose words match a rule is suggested the rule's entry, or given it straight away when the rule is automatic.
 * Rules only ever create the same entries a person could create by hand from the line (an income or expense entry, or a transfer between our own banks).
 */
@Injectable()
export class BankRulesService {
  constructor(private db: DbService, private audit: AuditService, private bank: BankService) {}

  private async check(i: Partial<BankRuleInput>, partial = false) {
    if (!partial || i.match_text !== undefined) if (!i.match_text || !i.match_text.trim()) throw new UnprocessableEntityException('Say what words in the statement line this rule looks for');
    if (i.min_kobo != null && i.max_kobo != null && i.min_kobo > i.max_kobo) throw new UnprocessableEntityException('The smallest amount cannot be more than the largest');
    if (i.account_code !== undefined || !partial) {
      const a = await this.db.one<any>(`SELECT type, sub_type FROM accounts WHERE code = $1 AND active`, [i.account_code]);
      if (!a) throw new UnprocessableEntityException(`Account ${i.account_code} does not exist in this company's chart of accounts`);
      const action = i.action ?? 'entry';
      if (action === 'entry' && !['expense', 'income'].includes(a.type)) throw new UnprocessableEntityException('A rule can post to an income or expense account. Use a manual journal for anything else.');
      if (action === 'transfer' && !['bank', 'cash'].includes(a.sub_type)) throw new UnprocessableEntityException(`${i.account_code} is not one of our bank or cash accounts`);
    }
  }

  list() {
    return this.db.rows(
      `SELECT r.*, a.name AS account_name, b.name AS bank_account_name FROM bank_rules r LEFT JOIN accounts a ON a.code = r.account_code LEFT JOIN bank_accounts b ON b.id = r.bank_account_id ORDER BY r.priority, r.name`);
  }

  async create(i: BankRuleInput, user: AuthUser) {
    await this.check(i);
    const row = await this.db.one(
      `INSERT INTO bank_rules (company_id, name, bank_account_id, direction, match_type, match_text, min_kobo, max_kobo, action, account_code, memo, auto_apply, active, priority, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15) RETURNING *`,
      [this.db.companyId, i.name.trim(), i.bank_account_id ?? null, i.direction ?? 'any', i.match_type ?? 'contains', i.match_text.trim(), i.min_kobo ?? null, i.max_kobo ?? null, i.action ?? 'entry', i.account_code, i.memo?.trim() || null, !!i.auto_apply, i.active ?? true, i.priority ?? 100, user.id]);
    await this.audit.record({ action: 'bank_rule.created', entity: 'bank_rule', entityId: row!.id, after: row });
    return row;
  }

  async update(id: string, i: Partial<BankRuleInput>) {
    const before = await this.db.one<any>(`SELECT * FROM bank_rules WHERE id = $1`, [id]);
    if (!before) throw new NotFoundException('Rule not found');
    await this.check({ ...before, ...i, min_kobo: i.min_kobo === undefined ? before.min_kobo : i.min_kobo, max_kobo: i.max_kobo === undefined ? before.max_kobo : i.max_kobo }, true);
    const sets: string[] = []; const p: any[] = [id];
    for (const [k, v] of Object.entries(i)) { if (v !== undefined && ['name', 'bank_account_id', 'direction', 'match_type', 'match_text', 'min_kobo', 'max_kobo', 'action', 'account_code', 'memo', 'auto_apply', 'active', 'priority'].includes(k)) { p.push(v); sets.push(`${k} = $${p.length}`); } }
    if (sets.length) await this.db.query(`UPDATE bank_rules SET ${sets.join(', ')} WHERE id = $1`, p);
    await this.audit.record({ action: 'bank_rule.updated', entity: 'bank_rule', entityId: id, before, after: i });
    return this.db.one(`SELECT * FROM bank_rules WHERE id = $1`, [id]);
  }

  async remove(id: string) {
    const before = await this.db.one<any>(`SELECT * FROM bank_rules WHERE id = $1`, [id]);
    if (!before) throw new NotFoundException('Rule not found');
    await this.db.query(`DELETE FROM bank_rules WHERE id = $1`, [id]);
    await this.audit.record({ action: 'bank_rule.deleted', entity: 'bank_rule', entityId: id, before });
    return { id, deleted: true };
  }

  /** Does this rule's description of a statement line fit this line? */
  static matches(r: any, t: any): boolean {
    if (!r.active) return false;
    if (r.bank_account_id && r.bank_account_id !== t.bank_account_id) return false;
    const amount = Number(t.amount_kobo);
    if (r.direction === 'in' && amount <= 0) return false;
    if (r.direction === 'out' && amount >= 0) return false;
    const abs = Math.abs(amount);
    if (r.min_kobo != null && abs < Number(r.min_kobo)) return false;
    if (r.max_kobo != null && abs > Number(r.max_kobo)) return false;
    const hay = `${t.description ?? ''} ${t.reference ?? ''}`.toLowerCase().replace(/\s+/g, ' ');
    const needle = String(r.match_text).toLowerCase().trim().replace(/\s+/g, ' ');
    if (r.match_type === 'equals') return String(t.description ?? '').toLowerCase().trim() === needle;
    if (r.match_type === 'starts_with') return String(t.description ?? '').toLowerCase().trim().startsWith(needle);
    return hay.includes(needle);
  }

  /** Carries out a rule's entry on one statement line. */
  private async carryOut(rule: any, txnId: string, user: AuthUser) {
    return rule.action === 'transfer' ? this.bank.transferFromLine(txnId, rule.account_code, user) : this.bank.createEntry(txnId, { account_code: rule.account_code, memo: rule.memo ?? undefined }, user);
  }

  /** The person pressed Apply on a suggested rule. */
  async applyToLine(txnId: string, user: AuthUser) {
    const t = await this.db.one<any>(`SELECT * FROM bank_transactions WHERE id = $1 FOR UPDATE`, [txnId]);
    if (!t) throw new NotFoundException('Statement line not found');
    if (t.status !== 'unmatched') throw new ConflictException(`This line is already ${t.status}`);
    if (!t.rule_id) throw new ConflictException('No rule matches this line');
    const rule = await this.db.one<any>(`SELECT * FROM bank_rules WHERE id = $1`, [t.rule_id]);
    if (!rule) throw new NotFoundException('That rule no longer exists');
    const r = await this.carryOut(rule, txnId, user);
    await this.db.query(`UPDATE bank_rules SET times_used = times_used + 1 WHERE id = $1`, [rule.id]);
    return r;
  }

  /**
   * Looks at the unmatched lines of one bank account (or all) and tags each with the first rule that fits (lowest priority number wins).
   * Automatic rules then post their entry. A line the rule cannot post (over the entry limit, a closed month) stays tagged as a suggestion.
   */
  async run(user: AuthUser, accountId?: string) {
    const rules = (await this.db.rows<any>(`SELECT * FROM bank_rules WHERE active ORDER BY priority, created_at`));
    if (!rules.length) return { tagged: 0, applied: 0, skipped: 0 };
    const lines = await this.db.rows<any>(`SELECT * FROM bank_transactions WHERE status = 'unmatched' ${accountId ? 'AND bank_account_id = $1' : ''} ORDER BY txn_date, created_at`, accountId ? [accountId] : []);
    let tagged = 0, applied = 0, skipped = 0;
    for (const t of lines) {
      const rule = rules.find((r) => BankRulesService.matches(r, t));
      if (!rule) { if (t.rule_id) await this.db.query(`UPDATE bank_transactions SET rule_id = NULL WHERE id = $1`, [t.id]); continue; }
      if (t.rule_id !== rule.id) await this.db.query(`UPDATE bank_transactions SET rule_id = $2 WHERE id = $1`, [t.id, rule.id]);
      tagged++;
      if (!rule.auto_apply) continue;
      const done = await this.db.attempt(() => this.carryOut(rule, t.id, user));
      if (done.ok) { applied++; await this.db.query(`UPDATE bank_rules SET times_used = times_used + 1 WHERE id = $1`, [rule.id]); }
      else skipped++;
    }
    if (tagged) await this.audit.record({ action: 'bank_rules.run', entity: 'bank_account', entityId: accountId ?? null as any, meta: { tagged, applied, skipped } });
    return { tagged, applied, skipped };
  }
}
