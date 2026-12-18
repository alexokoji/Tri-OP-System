import { BadRequestException, ConflictException, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { DbService } from '../../db/db.service';
import { today } from '../../common/util';
import { AuditService } from '../../platform/audit/audit.service';
import { AuthUser } from '../../platform/auth/auth.types';
import { LedgerService } from '../finance/ledger.service';
import { registerChartBanks } from './bank-register';
import { addDaysIso } from './payables.service';
import { AccountingSetupService } from './setup.service';
import { fingerprints, mapRows, Mapping, readStatement, suggestMapping } from './statement-import';

/** Statement lines are matched to journals when the amount is the same and the dates are within this many days. */
const MATCH_WINDOW_DAYS = 10;
/** A bank entry posted straight from a statement line (charges, interest) is limited; bigger ones go through a manual journal with approval. */
const DEFAULT_BANK_ENTRY_LIMIT_KOBO = 250_000 * 100;

const SOURCE_LABEL: Record<string, string> = {
  client_payment: 'Client payment', bill_payment: 'Supplier payment', requisition: 'Paid requisition', commission_paid: 'Commission payout', manual_journal: 'Manual journal',
  tax_remittance: 'Tax remittance', payroll_journal: 'Payroll', bank_entry: 'Bank entry', asset_purchase: 'Asset purchase', asset_disposal: 'Asset disposal', reversal: 'Reversal',
};

/** Bank accounts, statement import and reconciliation (ACC-03). */
@Injectable()
export class BankService {
  constructor(private db: DbService, private ledger: LedgerService, private audit: AuditService, private setup: AccountingSetupService) {}

  // ───────── Accounts ─────────

  private async assertLedgerAccount(code: string) {
    const a = await this.db.one(`SELECT type FROM accounts WHERE code = $1 AND active`, [code]);
    if (!a) throw new UnprocessableEntityException(`Account ${code} does not exist in this company's chart of accounts`);
    if (a.type !== 'asset') throw new UnprocessableEntityException(`Account ${code} is not an asset account, so a bank account cannot be booked to it`);
  }

  async createAccount(input: { name: string; bank_name: string; account_no?: string | null; account_name?: string | null; ledger_account_code: string; opening_balance_kobo?: number; opening_date?: string | null }, user: AuthUser) {
    await this.setup.ensure();
    await this.assertLedgerAccount(input.ledger_account_code);
    // A bank in the chart already has a bank record with no account number yet: fill that in rather than add a second one.
    await registerChartBanks(this.db, input.ledger_account_code);
    const placeholder = await this.db.one<any>(`SELECT id FROM bank_accounts WHERE ledger_account_code = $1 AND account_no IS NULL ORDER BY created_at LIMIT 1`, [input.ledger_account_code]);
    const row = placeholder
      ? await this.db.one(`UPDATE bank_accounts SET name = $2, bank_name = $3, account_no = $4, account_name = $5, opening_balance_kobo = $6, opening_date = $7 WHERE id = $1 RETURNING *`,
        [placeholder.id, input.name, input.bank_name, input.account_no ?? null, input.account_name ?? null, input.opening_balance_kobo ?? 0, input.opening_date ?? null])
      : await this.db.one(
        `INSERT INTO bank_accounts (company_id, name, bank_name, account_no, account_name, ledger_account_code, opening_balance_kobo, opening_date, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
        [this.db.companyId, input.name, input.bank_name, input.account_no ?? null, input.account_name ?? null, input.ledger_account_code, input.opening_balance_kobo ?? 0, input.opening_date ?? null, user.id]);
    await this.audit.record({ action: 'bank_account.created', entity: 'bank_account', entityId: row!.id, after: row });
    return row;
  }

  async updateAccount(id: string, patch: { name?: string; bank_name?: string; account_no?: string | null; account_name?: string | null; ledger_account_code?: string; opening_balance_kobo?: number; opening_date?: string | null; active?: boolean }) {
    const before = await this.db.one(`SELECT * FROM bank_accounts WHERE id = $1 FOR UPDATE`, [id]);
    if (!before) throw new NotFoundException('Bank account not found');
    if (patch.ledger_account_code && patch.ledger_account_code !== before.ledger_account_code) {
      await this.assertLedgerAccount(patch.ledger_account_code);
      const used = await this.db.one(`SELECT 1 FROM bank_transactions WHERE bank_account_id = $1 LIMIT 1`, [id]);
      if (used) throw new ConflictException('This account has imported statement lines, so its ledger account can no longer be changed');
    }
    const cols = ['name', 'bank_name', 'account_no', 'account_name', 'ledger_account_code', 'opening_balance_kobo', 'opening_date', 'active'];
    const sets: string[] = []; const p: any[] = [id];
    for (const c of cols) if ((patch as any)[c] !== undefined) { p.push((patch as any)[c]); sets.push(`${c} = $${p.length}`); }
    if (sets.length) await this.db.query(`UPDATE bank_accounts SET ${sets.join(', ')} WHERE id = $1`, p);
    const after = await this.db.one(`SELECT * FROM bank_accounts WHERE id = $1`, [id]);
    await this.audit.record({ action: 'bank_account.updated', entity: 'bank_account', entityId: id, before, after });
    return after;
  }

  async listAccounts() {
    await registerChartBanks(this.db);
    const accts = await this.db.rows(`SELECT b.*, a.name AS ledger_account_name, a.bank_group AS ledger_group FROM bank_accounts b LEFT JOIN accounts a ON a.code = b.ledger_account_code ORDER BY b.active DESC, b.name`);
    const out: any[] = [];
    for (const a of accts) out.push({ ...a, reconciliation: await this.reconciliation(a.id, today(), true) });
    return out;
  }

  private async account(id: string) {
    const a = await this.db.one(`SELECT * FROM bank_accounts WHERE id = $1`, [id]);
    if (!a) throw new NotFoundException('Bank account not found');
    return a;
  }

  // ───────── Statement import ─────────

  /** Reads a CSV or Excel statement. With dry_run it only reports what would happen (columns, suggested mapping, counts); otherwise it imports. */
  async importStatement(accountId: string, file: { buffer: Buffer; name: string } | undefined, opts: { mapping?: Mapping; dry_run?: boolean; header_row?: number; sheet?: string }, user: AuthUser) {
    if (!file?.buffer?.length) throw new BadRequestException('Choose a statement file (CSV or Excel)');
    const acct = await this.account(accountId);
    if (!acct.active) throw new UnprocessableEntityException('That bank account is not active');
    const parsed = await readStatement(file.buffer, file.name, { header_row: opts.header_row, sheet: opts.sheet });
    const suggested = suggestMapping(parsed.headers);
    const mapping = opts.mapping ?? (suggested.date && suggested.description && (suggested.amount || suggested.debit || suggested.credit) ? (suggested as Mapping) : undefined);
    if (!mapping) {
      if (opts.dry_run) return { dry_run: true, ready: false, headers: parsed.headers, sample: parsed.rows.slice(0, 8), suggested_mapping: suggested, header_row: parsed.header_row, total_rows: parsed.rows.length, kind: parsed.kind };
      throw new BadRequestException('Choose which columns hold the date, description and amount');
    }
    const { lines, errors } = mapRows(parsed, mapping);
    const prints = fingerprints(accountId, lines);
    const existing = new Set((await this.db.rows<{ fingerprint: string }>(`SELECT fingerprint FROM bank_transactions WHERE bank_account_id = $1 AND fingerprint = ANY($2::text[])`, [accountId, prints])).map((r) => r.fingerprint));
    const fresh = lines.map((l, i) => ({ l, f: prints[i] })).filter((x) => !existing.has(x.f));
    const summary = {
      total_rows: parsed.rows.length, valid: lines.length, importable: fresh.length, duplicates: lines.length - fresh.length, invalid: errors.length, errors: errors.slice(0, 50),
      from: lines.length ? lines.reduce((m, l) => (l.txn_date < m ? l.txn_date : m), lines[0].txn_date) : null, to: lines.length ? lines.reduce((m, l) => (l.txn_date > m ? l.txn_date : m), lines[0].txn_date) : null,
      money_in_kobo: fresh.filter((x) => x.l.amount_kobo > 0).reduce((s, x) => s + x.l.amount_kobo, 0), money_out_kobo: -fresh.filter((x) => x.l.amount_kobo < 0).reduce((s, x) => s + x.l.amount_kobo, 0),
    };
    if (opts.dry_run) {
      return { dry_run: true, ready: true, headers: parsed.headers, sample: parsed.rows.slice(0, 8), suggested_mapping: suggested, mapping, header_row: parsed.header_row, kind: parsed.kind, preview: fresh.slice(0, 10).map((x) => x.l), ...summary };
    }
    if (!lines.length) throw new UnprocessableEntityException(`None of the ${parsed.rows.length} rows could be read: ${errors[0]?.message ?? 'check the column choices'}`);
    const batch = await this.db.one(
      `INSERT INTO bank_import_batches (company_id, bank_account_id, file_name, file_kind, mapping, rows_total, rows_imported, rows_duplicate, rows_invalid, errors, imported_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
      [this.db.companyId, accountId, file.name.slice(0, 200), parsed.kind, JSON.stringify(mapping), parsed.rows.length, fresh.length, summary.duplicates, errors.length, JSON.stringify(summary.errors), user.id]);
    for (const { l, f } of fresh) {
      await this.db.query(
        `INSERT INTO bank_transactions (company_id, bank_account_id, batch_id, txn_date, description, reference, amount_kobo, balance_kobo, fingerprint) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [this.db.companyId, accountId, batch!.id, l.txn_date, l.description, l.reference, l.amount_kobo, l.balance_kobo, f]);
    }
    await this.audit.record({ action: 'bank_statement.imported', entity: 'bank_account', entityId: accountId, meta: { batch_id: batch!.id, file: file.name, imported: fresh.length, duplicates: summary.duplicates, invalid: errors.length } });
    return { dry_run: false, batch_id: batch!.id, imported: fresh.length, ...summary };
  }

  async listBatches(accountId?: string) {
    return this.db.rows(
      `SELECT b.*, a.name AS bank_account_name, u.full_name AS imported_by_name FROM bank_import_batches b JOIN bank_accounts a ON a.id = b.bank_account_id LEFT JOIN users u ON u.id = b.imported_by
        ${accountId ? 'WHERE b.bank_account_id = $1' : ''} ORDER BY b.imported_at DESC LIMIT 100`, accountId ? [accountId] : []);
  }

  // ───────── Transactions and suggested matches ─────────

  /**
   * Journals that touch the bank account's ledger account and are not yet matched to a statement line, with their net effect on the account
   * (debits positive). A statement line is money in (+) or out (-) from the bank's side, which has the same sign as a debit or credit to the asset.
   */
  private async openJournalLines(acct: any, from: string, to: string) {
    return this.db.rows<{ id: string; journal_no: string; entry_date: string; memo: string; source_type: string; source_id: string; net_kobo: number }>(
      `SELECT j.id, j.journal_no, j.entry_date, j.memo, j.source_type, j.source_id, sum(l.debit_kobo - l.credit_kobo)::bigint AS net_kobo
         FROM journals j JOIN journal_lines l ON l.journal_id = j.id JOIN accounts a ON a.id = l.account_id
        WHERE a.code = $1 AND j.entry_date BETWEEN $2 AND $3
          AND NOT EXISTS (SELECT 1 FROM bank_transactions t WHERE t.bank_account_id = $4 AND t.journal_id = j.id)
        GROUP BY j.id HAVING sum(l.debit_kobo - l.credit_kobo) <> 0 ORDER BY j.entry_date, j.journal_no`,
      [acct.ledger_account_code, from, to, acct.id]);
  }

  private label(j: any) { return SOURCE_LABEL[j.source_type] ?? j.source_type; }

  /** Assigns each unmatched line its closest same-amount journal, never offering one journal twice. */
  private assignSuggestions(txns: any[], journals: any[]) {
    const used = new Set<string>(); const out = new Map<string, any>();
    const days = (a: string, b: string) => Math.abs((Date.parse(a) - Date.parse(b)) / 86400000);
    for (const t of [...txns].sort((a, b) => (a.txn_date < b.txn_date ? -1 : 1))) {
      const cands = journals.filter((j) => !used.has(j.id) && j.net_kobo === t.amount_kobo && days(j.entry_date, t.txn_date) <= MATCH_WINDOW_DAYS)
        .sort((a, b) => days(a.entry_date, t.txn_date) - days(b.entry_date, t.txn_date));
      if (!cands.length) continue;
      const j = cands[0]; used.add(j.id);
      const d = Math.round(days(j.entry_date, t.txn_date));
      out.set(t.id, { journal_id: j.id, journal_no: j.journal_no, entry_date: j.entry_date, memo: j.memo, source_type: j.source_type, source_label: this.label(j), amount_kobo: j.net_kobo, days_apart: d, reason: `Same amount, ${d === 0 ? 'same day' : `${d} day${d === 1 ? '' : 's'} apart`}`, confident: d <= 3 });
    }
    return out;
  }

  async listTransactions(q: { bank_account_id?: string; status?: string; from?: string; to?: string; limit?: number }) {
    const p: any[] = []; const w = ['TRUE'];
    if (q.bank_account_id) { p.push(q.bank_account_id); w.push(`t.bank_account_id = $${p.length}`); }
    if (q.status) { p.push(q.status); w.push(`t.status = $${p.length}`); }
    if (q.from) { p.push(q.from); w.push(`t.txn_date >= $${p.length}`); }
    if (q.to) { p.push(q.to); w.push(`t.txn_date <= $${p.length}`); }
    const limit = Math.min(Math.max(q.limit ?? 500, 1), 2000);
    const rows = await this.db.rows(
      `SELECT t.*, a.name AS bank_account_name, j.journal_no, j.memo AS journal_memo, j.source_type AS journal_source, u.full_name AS matched_by_name,
              br.name AS rule_name, br.action AS rule_action, br.account_code AS rule_account_code, br.auto_apply AS rule_auto, ra.name AS rule_account_name
         FROM bank_transactions t JOIN bank_accounts a ON a.id = t.bank_account_id LEFT JOIN journals j ON j.id = t.journal_id LEFT JOIN users u ON u.id = t.matched_by
         LEFT JOIN bank_rules br ON br.id = t.rule_id AND t.status = 'unmatched' LEFT JOIN accounts ra ON ra.code = br.account_code
        WHERE ${w.join(' AND ')} ORDER BY t.txn_date DESC, t.created_at DESC LIMIT ${limit}`, p);
    const unmatched = rows.filter((r: any) => r.status === 'unmatched');
    const sugg = new Map<string, any>();
    for (const accountId of new Set(unmatched.map((r: any) => r.bank_account_id))) {
      const acct = await this.account(accountId as string);
      const mine = unmatched.filter((r: any) => r.bank_account_id === accountId);
      const dates = mine.map((r: any) => r.txn_date).sort();
      const js = await this.openJournalLines(acct, addDaysIso(dates[0], -MATCH_WINDOW_DAYS), addDaysIso(dates[dates.length - 1], MATCH_WINDOW_DAYS));
      for (const [k, v] of this.assignSuggestions(mine, js)) sugg.set(k, v);
    }
    return rows.map((r: any) => ({ ...r, journal_label: r.journal_source ? SOURCE_LABEL[r.journal_source] ?? r.journal_source : null, suggestion: sugg.get(r.id) ?? null }));
  }

  /** Candidate journals for one line: every unmatched journal on the account within the window, same-amount ones first. */
  async candidates(txnId: string) {
    const t = await this.txn(txnId);
    const acct = await this.account(t.bank_account_id);
    const js = await this.openJournalLines(acct, addDaysIso(t.txn_date, -30), addDaysIso(t.txn_date, 30));
    return js.map((j) => ({ ...j, source_label: this.label(j), exact: j.net_kobo === t.amount_kobo, same_sign: Math.sign(j.net_kobo) === Math.sign(t.amount_kobo) }))
      .sort((a, b) => Number(b.exact) - Number(a.exact) || Math.abs(Date.parse(a.entry_date) - Date.parse(t.txn_date)) - Math.abs(Date.parse(b.entry_date) - Date.parse(t.txn_date)));
  }

  private async txn(id: string, lock = false) {
    const t = await this.db.one(`SELECT * FROM bank_transactions WHERE id = $1 ${lock ? 'FOR UPDATE' : ''}`, [id]);
    if (!t) throw new NotFoundException('Statement line not found');
    return t;
  }

  async match(txnId: string, journalId: string, user: AuthUser) {
    const t = await this.txn(txnId, true);
    if (t.status === 'matched') throw new ConflictException('This statement line is already matched');
    const acct = await this.account(t.bank_account_id);
    const j = (await this.openJournalLines(acct, '1990-01-01', '2100-01-01')).find((x) => x.id === journalId);
    if (!j) {
      const exists = await this.db.one(`SELECT id FROM journals WHERE id = $1`, [journalId]);
      if (!exists) throw new NotFoundException('Journal not found');
      throw new ConflictException('That journal does not touch this bank account, or it is already matched to another statement line');
    }
    if (j.net_kobo !== t.amount_kobo) throw new UnprocessableEntityException(`The amounts differ: the statement line is ${t.amount_kobo} kobo and the journal moves ${j.net_kobo} kobo on this account`);
    await this.db.query(`UPDATE bank_transactions SET status = 'matched', journal_id = $2, matched_by = $3, matched_at = now() WHERE id = $1`, [txnId, journalId, user.id]);
    await this.audit.record({ action: 'bank_line.matched', entity: 'bank_transaction', entityId: txnId, meta: { journal_id: journalId, journal_no: j.journal_no, amount_kobo: t.amount_kobo } });
    return { id: txnId, status: 'matched', journal_id: journalId, journal_no: j.journal_no };
  }

  async unmatch(txnId: string) {
    const t = await this.txn(txnId, true);
    if (t.status === 'unmatched') throw new ConflictException('This statement line is not matched');
    await this.db.query(`UPDATE bank_transactions SET status = 'unmatched', journal_id = NULL, matched_by = NULL, matched_at = NULL, note = NULL WHERE id = $1`, [txnId]);
    await this.audit.record({ action: t.status === 'ignored' ? 'bank_line.unignored' : 'bank_line.unmatched', entity: 'bank_transaction', entityId: txnId, meta: { journal_id: t.journal_id } });
    return { id: txnId, status: 'unmatched' };
  }

  async ignore(txnId: string, note: string, user: AuthUser) {
    const t = await this.txn(txnId, true);
    if (t.status !== 'unmatched') throw new ConflictException(`Only an unmatched line can be ignored (this one is ${t.status})`);
    await this.db.query(`UPDATE bank_transactions SET status = 'ignored', note = $2, matched_by = $3, matched_at = now() WHERE id = $1`, [txnId, note, user.id]);
    await this.audit.record({ action: 'bank_line.ignored', entity: 'bank_transaction', entityId: txnId, meta: { note, amount_kobo: t.amount_kobo } });
    return { id: txnId, status: 'ignored' };
  }

  /** Accepts every suggestion that is within three days and unambiguous. */
  async autoMatch(accountId: string, user: AuthUser) {
    const acct = await this.account(accountId);
    const txns = await this.db.rows(`SELECT * FROM bank_transactions WHERE bank_account_id = $1 AND status = 'unmatched' ORDER BY txn_date`, [accountId]);
    if (!txns.length) return { matched: 0, remaining: 0 };
    const js = await this.openJournalLines(acct, addDaysIso(txns[0].txn_date, -MATCH_WINDOW_DAYS), addDaysIso(txns[txns.length - 1].txn_date, MATCH_WINDOW_DAYS));
    const sugg = this.assignSuggestions(txns, js);
    let matched = 0;
    for (const t of txns) {
      const s = sugg.get(t.id);
      if (!s || !s.confident) continue;
      await this.db.query(`UPDATE bank_transactions SET status = 'matched', journal_id = $2, matched_by = $3, matched_at = now() WHERE id = $1`, [t.id, s.journal_id, user.id]);
      matched++;
    }
    await this.audit.record({ action: 'bank_account.auto_matched', entity: 'bank_account', entityId: accountId, meta: { matched } });
    return { matched, remaining: txns.length - matched };
  }

  /** Posts a journal for a statement line that has no entry yet (bank charges, interest) and matches the line to it. */
  async createEntry(txnId: string, input: { account_code: string; memo?: string }, user: AuthUser) {
    const t = await this.txn(txnId, true);
    if (t.status !== 'unmatched') throw new ConflictException(`Only an unmatched line can be given an entry (this one is ${t.status})`);
    const acct = await this.account(t.bank_account_id);
    if (input.account_code === acct.ledger_account_code) throw new UnprocessableEntityException('Choose the other side of the entry, not the bank account itself');
    const a = await this.db.one(`SELECT type, name FROM accounts WHERE code = $1 AND active`, [input.account_code]);
    if (!a) throw new UnprocessableEntityException(`Account ${input.account_code} does not exist in this company's chart of accounts`);
    if (!['expense', 'income'].includes(a.type)) throw new UnprocessableEntityException('Only expense or income accounts (bank charges, interest) can be posted from a statement line. Use a manual journal for anything else.');
    const limit = Number((await this.setup.settings()).bank_entry_limit_kobo ?? DEFAULT_BANK_ENTRY_LIMIT_KOBO);
    if (Math.abs(t.amount_kobo) > limit) throw new UnprocessableEntityException(`Entries above ${limit / 100} naira need approval. Raise a manual journal instead.`);
    const abs = Math.abs(t.amount_kobo);
    const memo = input.memo?.trim() || `Bank entry: ${t.description}`;
    const { journal } = await this.ledger.post({
      date: t.txn_date, memo, sourceType: 'bank_entry', sourceId: t.id,
      lines: t.amount_kobo > 0
        ? [{ account_code: acct.ledger_account_code, debit_kobo: abs, memo: t.reference ?? undefined }, { account_code: input.account_code, credit_kobo: abs }]
        : [{ account_code: input.account_code, debit_kobo: abs }, { account_code: acct.ledger_account_code, credit_kobo: abs, memo: t.reference ?? undefined }],
    });
    await this.db.query(`UPDATE bank_transactions SET status = 'matched', journal_id = $2, matched_by = $3, matched_at = now() WHERE id = $1`, [txnId, journal.id, user.id]);
    await this.audit.record({ action: 'bank_line.entry_created', entity: 'bank_transaction', entityId: txnId, meta: { journal_id: journal.id, journal_no: journal.journal_no, account_code: input.account_code, amount_kobo: t.amount_kobo } });
    return { id: txnId, status: 'matched', journal_id: journal.id, journal_no: journal.journal_no };
  }

  /** A statement line that is money moving between our own banks: one journal between the two accounts, and the line is matched to it (no income or expense). */
  async transferFromLine(txnId: string, otherCode: string, user: AuthUser) {
    const t = await this.txn(txnId, true);
    if (t.status !== 'unmatched') throw new ConflictException(`Only an unmatched line can be treated as a transfer (this one is ${t.status})`);
    const acct = await this.account(t.bank_account_id);
    if (otherCode === acct.ledger_account_code) throw new UnprocessableEntityException('Choose the other bank account');
    const other = await this.db.one<any>(`SELECT sub_type FROM accounts WHERE code = $1 AND active`, [otherCode]);
    if (!other || !['bank', 'cash'].includes(other.sub_type)) throw new UnprocessableEntityException(`${otherCode} is not one of our bank or cash accounts`);
    const abs = Math.abs(t.amount_kobo);
    const { journal } = await this.ledger.post({
      date: t.txn_date, memo: `Transfer ${t.amount_kobo > 0 ? 'from' : 'to'} ${otherCode}: ${t.description}`, sourceType: 'bank_transfer_line', sourceId: t.id,
      lines: t.amount_kobo > 0 ? [{ account_code: acct.ledger_account_code, debit_kobo: abs, memo: t.reference ?? undefined }, { account_code: otherCode, credit_kobo: abs }] : [{ account_code: otherCode, debit_kobo: abs }, { account_code: acct.ledger_account_code, credit_kobo: abs, memo: t.reference ?? undefined }],
    });
    await this.db.query(`UPDATE bank_transactions SET status = 'matched', journal_id = $2, matched_by = $3, matched_at = now() WHERE id = $1`, [txnId, journal.id, user.id]);
    await this.audit.record({ action: 'bank_line.transfer_created', entity: 'bank_transaction', entityId: txnId, meta: { journal_id: journal.id, other: otherCode, amount_kobo: t.amount_kobo } });
    return { id: txnId, status: 'matched', journal_id: journal.id, journal_no: journal.journal_no };
  }

  // ───────── Reconciliation report ─────────

  /**
   * Where the account stands: the statement balance against the ledger, the lines still to resolve, and what explains the difference.
   * statement + books not yet on the statement - statement lines not yet in the books = adjusted bank balance, which must equal the ledger.
   */
  async reconciliation(accountId: string, asOf = today(), summaryOnly = false) {
    const acct = await this.account(accountId);
    const t = await this.db.one(
      `SELECT count(*)::int AS n, coalesce(sum(amount_kobo),0)::bigint AS total, min(txn_date) AS first_date, max(txn_date) AS last_date,
              count(*) FILTER (WHERE status = 'matched')::int AS matched_n, coalesce(sum(amount_kobo) FILTER (WHERE status = 'matched'),0)::bigint AS matched_total,
              count(*) FILTER (WHERE status = 'unmatched')::int AS unmatched_n, coalesce(sum(amount_kobo) FILTER (WHERE status = 'unmatched'),0)::bigint AS unmatched_total,
              count(*) FILTER (WHERE status = 'ignored')::int AS ignored_n, coalesce(sum(amount_kobo) FILTER (WHERE status = 'ignored'),0)::bigint AS ignored_total
         FROM bank_transactions WHERE bank_account_id = $1 AND txn_date <= $2`, [accountId, asOf]);
    const ledger = await this.db.one(
      `SELECT coalesce(sum(l.debit_kobo - l.credit_kobo),0)::bigint AS bal FROM journal_lines l JOIN journals j ON j.id = l.journal_id JOIN accounts a ON a.id = l.account_id WHERE a.code = $1 AND j.entry_date <= $2`,
      [acct.ledger_account_code, asOf]);
    const lastSign = await this.db.one(`SELECT r.*, u.full_name AS signed_off_by_name FROM bank_reconciliations r LEFT JOIN users u ON u.id = r.signed_off_by WHERE r.bank_account_id = $1 AND r.voided_at IS NULL ORDER BY r.signed_off_at DESC LIMIT 1`, [accountId]);
    const statementBalance = acct.opening_balance_kobo + t!.total;
    let ledgerOpen: any[] = [];
    if (t!.n) ledgerOpen = (await this.openJournalLines(acct, t!.first_date, asOf));
    const unmatchedLedger = ledgerOpen.reduce((s, j) => s + j.net_kobo, 0);
    const bankNotInBooks = t!.unmatched_total + t!.ignored_total;
    const adjusted = statementBalance + unmatchedLedger - bankNotInBooks;
    const difference = adjusted - ledger!.bal;
    const status = !t!.n ? 'no_statement' : t!.unmatched_n === 0 && ledgerOpen.length === 0 && difference === 0 ? 'reconciled' : t!.unmatched_n === 0 && difference === 0 ? 'ready' : t!.matched_n === 0 ? 'not_started' : 'in_progress';
    const summary = {
      bank_account_id: accountId, as_of: asOf, status,
      statement_balance_kobo: statementBalance, ledger_balance_kobo: ledger!.bal, opening_balance_kobo: acct.opening_balance_kobo,
      lines: t!.n, matched: t!.matched_n, unmatched: t!.unmatched_n, ignored: t!.ignored_n,
      matched_kobo: t!.matched_total, unmatched_kobo: t!.unmatched_total, ignored_kobo: t!.ignored_total,
      unmatched_ledger_count: ledgerOpen.length, unmatched_ledger_kobo: unmatchedLedger,
      adjusted_balance_kobo: adjusted, difference_kobo: difference, balanced: difference === 0,
      first_line_date: t!.first_date, last_line_date: t!.last_date,
      last_signoff: lastSign ? { id: lastSign.id, as_of: lastSign.as_of, signed_off_at: lastSign.signed_off_at, signed_off_by_name: lastSign.signed_off_by_name } : null,
    };
    if (summaryOnly) return summary;
    const unmatchedLines = await this.db.rows(`SELECT id, txn_date, description, reference, amount_kobo, status, note FROM bank_transactions WHERE bank_account_id = $1 AND status IN ('unmatched','ignored') AND txn_date <= $2 ORDER BY txn_date`, [accountId, asOf]);
    return {
      ...summary, bank_account: { id: acct.id, name: acct.name, bank_name: acct.bank_name, account_no: acct.account_no, ledger_account_code: acct.ledger_account_code },
      unmatched_lines: unmatchedLines, unmatched_ledger: ledgerOpen.map((j) => ({ ...j, source_label: this.label(j) })),
    };
  }

  async signOff(accountId: string, asOf: string, note: string | undefined, user: AuthUser) {
    const r: any = await this.reconciliation(accountId, asOf);
    if (r.status === 'no_statement') throw new ConflictException('There are no statement lines to reconcile');
    if (r.unmatched > 0) throw new ConflictException(`${r.unmatched} statement line${r.unmatched === 1 ? '' : 's'} still need to be matched, given an entry or ignored`);
    if (!r.balanced) throw new ConflictException(`The adjusted bank balance is ${r.difference_kobo} kobo away from the ledger. Check the opening balance and the unmatched items.`);
    const row = await this.db.one(
      `INSERT INTO bank_reconciliations (company_id, bank_account_id, as_of, statement_balance_kobo, ledger_balance_kobo, unmatched_bank_kobo, unmatched_ledger_kobo, difference_kobo, ignored_count, note, signed_off_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
      [this.db.companyId, accountId, asOf, r.statement_balance_kobo, r.ledger_balance_kobo, r.ignored_kobo, r.unmatched_ledger_kobo, r.difference_kobo, r.ignored, note ?? null, user.id]);
    await this.audit.record({ action: 'bank_reconciliation.signed_off', entity: 'bank_account', entityId: accountId, after: row });
    return row;
  }

  async signOffs(accountId: string) {
    return this.db.rows(`SELECT r.*, u.full_name AS signed_off_by_name, vu.full_name AS voided_by_name, (SELECT q.id FROM reconciliation_undo_requests q WHERE q.reconciliation_id = r.id AND q.status = 'pending' LIMIT 1) AS pending_undo_id FROM bank_reconciliations r LEFT JOIN users u ON u.id = r.signed_off_by LEFT JOIN users vu ON vu.id = r.voided_by WHERE r.bank_account_id = $1 ORDER BY r.signed_off_at DESC LIMIT 50`, [accountId]);
  }

  /** Statement lines dated in a period that nobody has resolved yet, across all active bank accounts (used by the period close checklist). */
  async unresolvedInPeriod(from: string, to: string): Promise<number> {
    const r = await this.db.one(`SELECT count(*)::int AS n FROM bank_transactions t JOIN bank_accounts a ON a.id = t.bank_account_id WHERE a.active AND t.status = 'unmatched' AND t.txn_date BETWEEN $1 AND $2`, [from, to]);
    return r!.n;
  }
}
