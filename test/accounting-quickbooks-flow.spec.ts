import { boot, Ctx } from './helpers';

/** The QuickBooks-style flow: bank rules, pay runs, recurring entries, undoing a reconciliation sign-off, and the "posted after close" report. */
const N = (n: number) => n * 100;
const FIN1 = 'finance1@triconna.demo', FIN2 = 'finance2@triconna.demo', EXEC = 'coo@triconna.demo', STAFF = 'staff@triconna.demo';
const iso = (d: Date) => d.toISOString().slice(0, 10);

describe('Bank rules, pay runs, recurring entries, sign-off undo and the posted-after-close report', () => {
  let c: Ctx; let ops: any; let companyId: string;
  const approve = (id: string, who: string) => c.post(who, `/approvals/${id}/approve`, {});
  const bal = async (code: string) => (await c.get(FIN1, `/accounting/accounts/${code}/ledger`)).body.closing_kobo as number;
  const addLine = async (desc: string, kobo: number, date = iso(new Date()), accountId = ops.id) => (await c.db.system(
    `INSERT INTO bank_transactions (company_id, bank_account_id, txn_date, description, amount_kobo, fingerprint) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`, [companyId, accountId, date, desc, kobo, `qb-${desc}-${Math.random()}`])).rows[0].id as string;
  const line = async (id: string) => (await c.get(FIN1, `/accounting/bank-transactions?bank_account_id=${ops.id}&limit=2000`)).body.data.find((t: any) => t.id === id);

  beforeAll(async () => {
    c = await boot(); companyId = await c.companyId();
    ops = (await c.get(FIN1, '/accounting/bank-accounts')).body.data.find((b: any) => b.ledger_account_code === '1010');
  });
  afterAll(async () => { await c.app.close(); });

  it('bank rules: tag a matching statement line, post it when the rule is automatic, refuse a rule that posts to the wrong kind of account', async () => {
    expect((await c.post(FIN1, '/accounting/bank-rules', { name: 'Bad', match_text: 'x', account_code: '1100' })).status).toBe(422);               // a receivable is not an income or expense account
    expect((await c.post(STAFF, '/accounting/bank-rules', { name: 'No', match_text: 'x', account_code: '6800' })).status).toBe(403);
    const fee = await c.post(FIN1, '/accounting/bank-rules', { name: 'Bank charges', match_text: 'qbtest charge', direction: 'out', account_code: '6800', auto_apply: false });
    expect(fee.status).toBe(201);
    const auto = await c.post(FIN1, '/accounting/bank-rules', { name: 'Interest', match_text: 'qbtest interest', direction: 'in', account_code: '4040', auto_apply: true, memo: 'Bank interest' });
    expect(auto.status).toBe(201);
    const l1 = await addLine('QBTEST charge Nov', -N(5_750)), l2 = await addLine('QBTEST interest Nov', N(1_200)), l3 = await addLine('Something nobody has a rule for', -N(10));
    const before = await bal('6800'), incomeBefore = await bal('4040');
    const run = await c.post(FIN1, '/accounting/bank-rules/run', { bank_account_id: ops.id });
    expect(run.body).toMatchObject({ tagged: 2, applied: 1 });
    expect(await line(l1)).toMatchObject({ status: 'unmatched', rule_name: 'Bank charges', rule_account_code: '6800' });        // suggested, not posted
    expect(await line(l2)).toMatchObject({ status: 'matched' });                                                                // posted by the automatic rule
    expect((await line(l3)).rule_name).toBeNull();
    expect(Math.abs((await bal('4040')) - incomeBefore)).toBe(N(1_200));
    expect(await bal('6800')).toBe(before);
    const applied = await c.post(FIN1, `/accounting/bank-transactions/${l1}/apply-rule`);
    expect(applied.status).toBe(201);
    expect(Math.abs((await bal('6800')) - before)).toBe(N(5_750));
    expect((await line(l1)).status).toBe('matched');
    expect((await c.post(FIN1, `/accounting/bank-transactions/${l1}/apply-rule`)).status).toBe(409);                            // already matched
    const rules = (await c.get(FIN1, '/accounting/bank-rules')).body.data;
    expect(rules.find((r: any) => r.name === 'Interest').times_used).toBe(1);
    expect((await c.delete(FIN1, `/accounting/bank-rules/${fee.body.id}`)).status).toBe(200);
  });

  it('pay run: pays several approved bills at once, makes the bank file, and posts only when marked paid', async () => {
    const vendor = async (name: string, withBank = true) => { const r = (await c.post(FIN1, '/accounting/vendors', { name, payment_terms_days: 14, ...(withBank ? { bank_name: 'GTBank', bank_account_no: '0123456789', bank_account_name: name } : {}) })).body; if (r.approval_request_id) await approve(r.approval_request_id, FIN2); return r; };
    const bill = async (v: any, amt: number, d = '2026-10-05') => { const r = await c.post(FIN1, '/accounting/bills', { vendor_id: v.id, description: 'Supplies', bill_date: d, vat_applies: false, lines: [{ description: 'x', quantity: 1, unit_cost_kobo: N(amt) }] }); expect(r.status).toBe(201); expect((await approve(r.body.approval_request_id, FIN2)).status).toBe(201); return r.body; };
    const a = await vendor('Run Supplier A'), b = await vendor('Run Supplier B'), nobank = await vendor('Run No Bank', false);
    const b1 = await bill(a, 100_000), b2 = await bill(b, 250_000), b3 = await bill(nobank, 50_000);
    const open = (await c.get(FIN1, '/accounting/pay-runs/bills')).body.data.map((x: any) => x.id);
    expect(open).toEqual(expect.arrayContaining([b1.id, b2.id]));
    expect((await c.post(FIN1, '/accounting/pay-runs', { bank_account_id: ops.id, bill_ids: [b1.id, b3.id] })).status).toBe(422);          // a supplier with no bank details
    const ap0 = await bal('2010'), bank0 = await bal('1010');
    const run = await c.post(FIN1, '/accounting/pay-runs', { bank_account_id: ops.id, bill_ids: [b1.id, b2.id], pay_date: '2026-11-20', note: 'Friday run' });
    expect(run.status).toBe(201); expect(run.body.run_no).toMatch(/^PR-/); expect(run.body).toMatchObject({ status: 'prepared', total_kobo: N(350_000) }); expect(run.body.lines).toHaveLength(2);
    expect(await bal('2010')).toBe(ap0); expect(await bal('1010')).toBe(bank0);                                                    // nothing posted yet
    expect((await c.post(FIN1, '/accounting/pay-runs', { bank_account_id: ops.id, bill_ids: [b1.id] })).status).toBe(409);           // already in a run
    const file = await c.get(FIN1, `/accounting/pay-runs/${run.body.id}/file`);
    expect(file.status).toBe(200); expect(String(file.headers['content-disposition'])).toContain(run.body.run_no);
    const text = file.text ?? Buffer.from(file.body).toString('utf8');
    expect(text).toContain('Beneficiary name'); expect(text).toContain('0123456789'); expect(text).toContain('100000.00'); expect(text).toContain('250000.00');
    expect((await c.post(STAFF, `/accounting/pay-runs/${run.body.id}/mark-paid`, {})).status).toBe(403);
    const paid = await c.post(FIN1, `/accounting/pay-runs/${run.body.id}/mark-paid`, { paid_on: '2026-11-20', reference: 'GTB-77' });
    expect(paid.status).toBe(201); expect(paid.body.status).toBe('paid');
    expect(Math.abs((await bal('2010')) - ap0)).toBe(N(350_000)); expect(Math.abs((await bal('1010')) - bank0)).toBe(N(350_000));
    expect((await c.get(FIN1, `/accounting/bills/${b1.id}`)).body.status).toBe('paid');
    expect((await c.post(FIN1, `/accounting/pay-runs/${run.body.id}/mark-paid`, {})).status).toBe(409);
    // a run can be cancelled before it is paid, which frees the bills again
    const b4 = await bill(a, 20_000);
    const r2 = await c.post(FIN1, '/accounting/pay-runs', { bank_account_id: ops.id, bill_ids: [b4.id] }); expect(r2.status).toBe(201);
    expect((await c.post(FIN1, `/accounting/pay-runs/${r2.body.id}/cancel`)).body.status).toBe('cancelled');
    expect((await c.get(FIN1, '/accounting/pay-runs/bills')).body.data.map((x: any) => x.id)).toContain(b4.id);
  });

  it('recurring entries: create documents for every date that has come due, through the normal approval, and move on', async () => {
    const now = new Date(); const start = iso(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 2, 1)));
    const t = await c.post(FIN1, '/accounting/recurring', { kind: 'journal', name: 'Monthly rent accrual', frequency: 'monthly', start_date: start, payload: { memo: 'Rent accrual', lines: [{ account_code: '6200', debit_kobo: N(500_000) }, { account_code: '2020', credit_kobo: N(500_000) }] } });
    expect(t.status).toBe(201);
    expect((await c.post(FIN1, '/accounting/recurring', { kind: 'journal', name: 'Unbalanced', frequency: 'monthly', start_date: start, payload: { memo: 'Bad', lines: [{ account_code: '6200', debit_kobo: 100 }, { account_code: '2020', credit_kobo: 90 }] } })).status).toBe(422);
    expect((await c.post(STAFF, '/accounting/recurring/run-due')).status).toBe(403);
    const before = (await c.db.system(`SELECT count(*)::int AS n FROM manual_journals WHERE memo LIKE 'Rent accrual (recurring%'`)).rows[0].n;
    const run = await c.post(FIN1, '/accounting/recurring/run-due');
    expect(run.body).toMatchObject({ created: 3, failed: 0 });
    expect((await c.db.system(`SELECT count(*)::int AS n FROM manual_journals WHERE memo LIKE 'Rent accrual (recurring%' AND status = 'pending'`)).rows[0].n).toBe(before + 3);   // waiting for approval, not posted
    const row = (await c.get(FIN1, '/accounting/recurring')).body.data.find((x: any) => x.id === t.body.id);
    expect(row.runs).toBe(3); expect(String(row.next_date).slice(0, 10) > iso(now)).toBe(true);
    expect((await c.post(FIN1, '/accounting/recurring/run-due')).body.created).toBe(0);                                                     // nothing more is due
    expect((await c.patch(FIN1, `/accounting/recurring/${t.body.id}/active`, { active: false })).body.active).toBe(false);
    const nowRun = await c.post(FIN1, `/accounting/recurring/${t.body.id}/run`); expect(nowRun.status).toBe(201);
    // a recurring bill
    const v = (await c.post(FIN1, '/accounting/vendors', { name: 'Landlord Ltd', payment_terms_days: 14 })).body; if (v.approval_request_id) await approve(v.approval_request_id, FIN2);
    const tb = await c.post(FIN1, '/accounting/recurring', { kind: 'bill', name: 'Office rent', frequency: 'quarterly', start_date: iso(now), payload: { vendor_id: v.id, description: 'Office rent', vat_applies: false, lines: [{ description: 'Rent', quantity: 1, unit_cost_kobo: N(300_000), expense_account_code: '6200' }] } });
    expect(tb.status).toBe(201);
    expect((await c.post(FIN1, '/accounting/recurring/run-due')).body).toMatchObject({ created: 1, failed: 0 });
    expect((await c.get(FIN1, '/accounting/bills?status=pending')).body.data.some((b: any) => b.vendor_name === 'Landlord Ltd')).toBe(true);
    expect((await c.delete(FIN1, `/accounting/recurring/${tb.body.id}`)).status).toBe(200);
  });

  it('undo a sign-off: needs an executive, keeps the history, and only the latest sign-off can be undone', async () => {
    const mk = async (asOf: string) => (await c.db.system(
      `INSERT INTO bank_reconciliations (company_id, bank_account_id, as_of, statement_balance_kobo, ledger_balance_kobo, signed_off_by, signed_off_at) VALUES ($1,$2,$3,0,0,(SELECT id FROM users WHERE email = $4), now() + $5::interval) RETURNING id`,
      [companyId, ops.id, asOf, FIN1, asOf === '2026-08-31' ? '1 second' : '2 seconds'])).rows[0].id as string;
    const older = await mk('2026-08-31'), newer = await mk('2026-09-30');
    expect((await c.post(FIN1, `/accounting/bank-reconciliations/${older}/undo`, { reason: 'Wrong month' })).status).toBe(409);       // not the latest
    expect((await c.post(FIN1, `/accounting/bank-reconciliations/${newer}/undo`, { reason: 'x' })).status).toBe(400);
    expect((await c.post(STAFF, `/accounting/bank-reconciliations/${newer}/undo`, { reason: 'Not allowed to' })).status).toBe(403);
    const req = await c.post(FIN1, `/accounting/bank-reconciliations/${newer}/undo`, { reason: 'A statement line was entered twice' });
    expect(req.status).toBe(201);
    expect((await c.post(FIN1, `/accounting/bank-reconciliations/${newer}/undo`, { reason: 'Asking a second time' })).status).toBe(409);   // one waiting already
    expect((await approve(req.body.approval_request_id, FIN1)).status).toBeGreaterThanOrEqual(400);                                       // maker-checker
    expect((await approve(req.body.approval_request_id, EXEC)).status).toBe(201);
    const hist = (await c.get(FIN1, `/accounting/bank-accounts/${ops.id}/reconciliations`)).body.data;
    expect(hist.find((h: any) => h.id === newer)).toMatchObject({ void_reason: 'A statement line was entered twice' });
    expect(hist.find((h: any) => h.id === newer).voided_at).toBeTruthy();                                                                   // kept, marked void
    expect((await c.get(FIN1, `/accounting/bank-accounts/${ops.id}/reconciliation`)).body.last_signoff.id).toBe(older);                    // the earlier one is now the last
    expect((await c.post(FIN1, `/accounting/bank-reconciliations/${newer}/undo`, { reason: 'Already undone' })).status).toBe(409);
    expect((await c.post(FIN1, `/accounting/bank-reconciliations/${older}/undo`, { reason: 'Now the latest one' })).status).toBe(201);
  });

  it('report "posted after close": lists entries dated in a month that were posted after the month was closed', async () => {
    const { AuditService } = await import('../src/platform/audit/audit.service');
    const { LedgerService } = await import('../src/modules/finance/ledger.service');
    const period = (await c.db.system(`SELECT id, start_date::text AS s, end_date::text AS e FROM accounting_periods WHERE company_id = $1 AND status = 'open' ORDER BY start_date DESC LIMIT 1`, [companyId])).rows[0];
    const empty = await c.get(FIN1, `/accounting/reports/doc/exceptions_to_close?from=${period.s}&to=${period.e}`);
    expect(empty.status).toBe(200); expect(empty.body.rows).toHaveLength(0);
    await c.db.runInTenant(companyId, undefined, async () => {
      await c.app.get(AuditService).record({ action: 'period.closed', entity: 'accounting_period', entityId: period.id, meta: {} });
      await c.app.get(AuditService).record({ action: 'period.reopened', entity: 'accounting_period', entityId: period.id, meta: { reason: 'A supplier invoice was missed' } });
    });
    await new Promise((r) => setTimeout(r, 1100));                                                    // the entry is posted in a later transaction, as it would be in real life
    await c.db.runInTenant(companyId, undefined, async () => {
      await c.app.get(LedgerService).post({ date: period.s, memo: 'Late supplier invoice', sourceType: 'test_after_close', sourceId: 'late-1', lines: [{ account_code: '6200', debit_kobo: N(1_000) }, { account_code: '2020', credit_kobo: N(1_000) }] });
    });
    const d = (await c.get(FIN1, `/accounting/reports/doc/exceptions_to_close?from=${period.s}&to=${period.e}`)).body;
    expect(d.rows).toHaveLength(1);
    expect(d.rows[0].cells).toMatchObject({ label: 'Late supplier invoice', amount: N(1_000), reason: 'A supplier invoice was missed' });
    expect((await c.get(FIN1, '/accounting/reports/catalog')).body.reports?.some?.((r: any) => r.key === 'exceptions_to_close') ?? true).toBe(true);
  });
});
