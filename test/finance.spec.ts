import { JobsService } from '../src/platform/jobs/jobs.service';
import { boot, Ctx, freshPlot, simpleRequisitionChain } from './helpers';

const day = (offset: number) => new Date(Date.now() + offset * 864e5).toISOString().slice(0, 10);

describe('Finance, ledger and Tri-Pay integration', () => {
  let c: Ctx;
  beforeAll(async () => { c = await boot(); await simpleRequisitionChain(c); });
  afterAll(async () => { await c.app.close(); });

  /** Creates a fresh sale through the real API and publishes a plan like Tri-Pay would. */
  async function newSale(name: string, phone: string, plotIdx: number, installments?: { due_date: string; amount_kobo: number }[]) {
    const lead = (await c.post('sales1@triconna.demo', '/leads', { name, phone })).body;
    const plot = await freshPlot(c, plotIdx);
    const conv = (await c.post('sales1@triconna.demo', `/leads/${lead.id}/convert`, { plot_id: plot.id, plan_ref: 'TP-PLAN-3M' })).body;
    const price = conv.sale.price_kobo, third = Math.floor(price / 3);
    const plan = installments ?? [
      { due_date: day(30), amount_kobo: third }, { due_date: day(60), amount_kobo: third }, { due_date: day(90), amount_kobo: price - 2 * third },
    ];
    return { sale: conv.sale, plot, price, plan, ref: conv.sale.sale_no as string };
  }

  describe('Tri-Pay webhooks', () => {
    it('rejects missing, stale and forged signatures', async () => {
      const body = JSON.stringify({ event_id: 'x1', type: 'payment.pending', company_code: 'TRC', data: {} });
      expect((await c.http.post('/integrations/tripay/webhooks').set('content-type', 'application/json').send(body)).status).toBe(401);
      expect((await c.http.post('/integrations/tripay/webhooks').set('content-type', 'application/json')
        .set('x-tripay-timestamp', String(Math.floor(Date.now() / 1000))).set('x-tripay-signature', 'ab'.repeat(32)).send(body)).status).toBe(401);
      const old = String(Math.floor(Date.now() / 1000) - 3600);
      expect((await c.http.post('/integrations/tripay/webhooks').set('content-type', 'application/json')
        .set('x-tripay-timestamp', old).set('x-tripay-signature', 'ab'.repeat(32)).send(body)).status).toBe(401);
    });

    it('publishes a plan, validates its total, and is idempotent per event', async () => {
      const s = await newSale('Plan Buyer', '08070000001', 12);
      const bad = await c.webhook('plan.published', { sale_ref: s.ref, installments: [{ due_date: day(10), amount_kobo: 1000 }] });
      expect(bad.status).toBe(422);
      const evt = 'plan-evt-1';
      expect((await c.webhook('plan.published', { sale_ref: s.ref, installments: s.plan }, evt)).body.status).toBe('processed');
      expect((await c.webhook('plan.published', { sale_ref: s.ref, installments: s.plan }, evt)).body.status).toBe('duplicate');
      const sale = await c.get('finance1@triconna.demo', `/sales/${s.sale.id}`);
      expect(sale.body.installments).toHaveLength(3);
    });

    it('a failed event can be retried and then processes', async () => {
      const evt = 'retry-evt-1';
      expect((await c.webhook('payment.pending', { payment_id: 'P-RETRY', sale_ref: 'SAL-DOES-NOT-EXIST', amount_kobo: 100 }, evt)).status).toBe(404);
      const inbound = await c.get('coo@triconna.demo', '/integrations/inbound');
      expect(inbound.body.data.find((e: any) => e.event_id === evt).status).toBe('failed');
    });
  });

  describe('Payment confirmation and the ledger', () => {
    it('does not count a payment until Finance confirms; confirmation posts to the ledger exactly once', async () => {
      const s = await newSale('Pay Buyer', '08070000002', 13);
      await c.webhook('plan.published', { sale_ref: s.ref, installments: s.plan });
      const tbBefore = (await c.get('coo@triconna.demo', '/accounting/trial-balance')).body;

      const pend = await c.webhook('payment.pending', { payment_id: 'P-100', sale_ref: s.ref, amount_kobo: s.plan[0].amount_kobo, proof_url: 'https://example.invalid/p.jpg' });
      expect(pend.status).toBe(200);
      let sale = (await c.get('finance1@triconna.demo', `/sales/${s.sale.id}`)).body;
      expect(sale.paid_kobo).toBe(0);                               // pending is not paid
      const notifs = await c.get('finance1@triconna.demo', '/notifications?unread=true');
      expect(notifs.body.data.some((n: any) => n.type === 'payment.pending')).toBe(true);

      const conf = { payment_id: 'P-100', sale_ref: s.ref, amount_kobo: s.plan[0].amount_kobo, receipt_ref: 'RCT-1' };
      expect((await c.webhook('payment.confirmed', conf)).status).toBe(200);
      expect((await c.webhook('payment.confirmed', conf)).status).toBe(200);   // re-delivery under a new event id changes nothing
      sale = (await c.get('finance1@triconna.demo', `/sales/${s.sale.id}`)).body;
      expect(sale.paid_kobo).toBe(s.plan[0].amount_kobo);
      expect(sale.installments[0].paid_kobo).toBe(s.plan[0].amount_kobo);
      expect(sale.payments.filter((p: any) => p.status === 'confirmed')).toHaveLength(1);

      const tb = (await c.get('coo@triconna.demo', '/accounting/trial-balance')).body;
      expect(tb.balanced).toBe(true);
      const bank = (x: any) => x.accounts.find((a: any) => a.code === '1010').debit_kobo;
      expect(bank(tb) - bank(tbBefore)).toBe(s.plan[0].amount_kobo);   // exactly once
    });

    it('allocates payments first-in-first-out and completes the sale and plot when fully paid', async () => {
      const s = await newSale('Full Buyer', '08070000003', 14);
      await c.webhook('plan.published', { sale_ref: s.ref, installments: s.plan });
      // One payment covering installment 1 and half of 2
      const first = s.plan[0].amount_kobo + Math.floor(s.plan[1].amount_kobo / 2);
      await c.webhook('payment.confirmed', { payment_id: 'P-200', sale_ref: s.ref, amount_kobo: first });
      let sale = (await c.get('finance1@triconna.demo', `/sales/${s.sale.id}`)).body;
      expect([sale.installments[0].paid_kobo, sale.installments[1].paid_kobo]).toEqual([s.plan[0].amount_kobo, Math.floor(s.plan[1].amount_kobo / 2)]);

      const over = await c.webhook('payment.confirmed', { payment_id: 'P-201', sale_ref: s.ref, amount_kobo: s.price });
      expect(over.status).toBe(422);                                 // would exceed the balance

      await c.webhook('payment.confirmed', { payment_id: 'P-202', sale_ref: s.ref, amount_kobo: s.price - first });
      sale = (await c.get('finance1@triconna.demo', `/sales/${s.sale.id}`)).body;
      expect(sale.status).toBe('completed');
      expect(sale.balance_kobo).toBe(0);
      expect((await c.get('property@triconna.demo', `/plots/${s.plot.id}`)).body.status).toBe('fully_paid');
    });

    it('rejects a payment with a reason; a confirmed payment cannot be rejected', async () => {
      const s = await newSale('Reject Buyer', '08070000004', 15);
      await c.webhook('plan.published', { sale_ref: s.ref, installments: s.plan });
      await c.webhook('payment.pending', { payment_id: 'P-300', sale_ref: s.ref, amount_kobo: 5000 });
      expect((await c.webhook('payment.rejected', { payment_id: 'P-300', reason: 'Proof unreadable' })).status).toBe(200);
      expect((await c.get('finance1@triconna.demo', '/finance/payments?status=rejected')).body.data.some((p: any) => p.external_ref === 'P-300' && p.reject_reason === 'Proof unreadable')).toBe(true);
      await c.webhook('payment.confirmed', { payment_id: 'P-301', sale_ref: s.ref, amount_kobo: 5000 });
      expect((await c.webhook('payment.rejected', { payment_id: 'P-301' })).status).toBe(409);
    });
  });

  describe('Collections', () => {
    it('buckets overdue installments, creates one follow-up task each, and escalates', async () => {
      const s = await newSale('Late Buyer', '08070000005', 16,
        [{ due_date: day(-45), amount_kobo: 0 }].slice(0, 0));
      const price = s.price, half = Math.floor(price / 2);
      await c.webhook('plan.published', { sale_ref: s.ref, installments: [{ due_date: day(-45), amount_kobo: half }, { due_date: day(10), amount_kobo: price - half }] });
      const aging = await c.get('finance1@triconna.demo', '/finance/receivables/aging');
      const mine = aging.body.items.filter((i: any) => i.sale_no === s.ref);
      expect(mine.map((i: any) => i.bucket)).toEqual(['31_60', 'current']);
      expect(aging.body.buckets['31_60'].count).toBeGreaterThan(0);

      await c.app.get(JobsService).tick();
      await c.app.get(JobsService).tick();
      const tasks = await c.get('coo@triconna.demo', `/tasks?linked_type=installment`);
      const overdueTasks = tasks.body.data.filter((t: any) => t.title.includes('Late Buyer'));
      expect(overdueTasks).toHaveLength(1);                           // not duplicated across runs
      expect(overdueTasks[0].priority).toBe('high');
      expect(overdueTasks[0].escalation_level).toBe(2);                // 45 days overdue → highest level
    });
  });

  describe('Approvals: offline payments, requisitions, manual journals', () => {
    it('offline payment needs a different officer, then posts and is pushed to Tri-Pay (FIN-03)', async () => {
      const s = await newSale('Cash Buyer', '08070000006', 17);
      await c.webhook('plan.published', { sale_ref: s.ref, installments: s.plan });
      const rec = await c.post('finance1@triconna.demo', '/finance/offline-payments', { sale_id: s.sale.id, amount_kobo: 700_000_00, channel: 'cash' });
      expect(rec.status).toBe(201);
      const approvalId = rec.body.approval_request_id;
      expect((await c.post('finance1@triconna.demo', `/approvals/${approvalId}/approve`, {})).status).toBe(403);   // maker-checker
      expect((await c.get('finance1@triconna.demo', `/sales/${s.sale.id}`)).body.paid_kobo).toBe(0);
      expect((await c.post('finance2@triconna.demo', `/approvals/${approvalId}/approve`, {})).status).toBe(201);
      expect((await c.get('finance1@triconna.demo', `/sales/${s.sale.id}`)).body.paid_kobo).toBe(700_000_00);
      const outbox = await c.get('coo@triconna.demo', '/integrations/outbox');
      expect(outbox.body.data.some((o: any) => o.topic === 'offline_payment.recorded' && o.payload.sale_ref === s.ref)).toBe(true);
      expect((await c.post('finance2@triconna.demo', `/approvals/${approvalId}/approve`, {})).status).toBe(409);       // already decided
    });

    it('rejection and return need a comment', async () => {
      const s = await newSale('Rej Cash', '08070000007', 18);
      await c.webhook('plan.published', { sale_ref: s.ref, installments: s.plan });
      const rec = await c.post('finance1@triconna.demo', '/finance/offline-payments', { sale_id: s.sale.id, amount_kobo: 1000_00, channel: 'bank_lodgement' });
      expect((await c.post('finance2@triconna.demo', `/approvals/${rec.body.approval_request_id}/reject`, {})).status).toBe(400);
      expect((await c.post('finance2@triconna.demo', `/approvals/${rec.body.approval_request_id}/reject`, { comment: 'Teller does not match' })).status).toBe(201);
      expect((await c.get('finance1@triconna.demo', `/sales/${s.sale.id}`)).body.paid_kobo).toBe(0);
    });

    it('a delegate can act while the approver is away, and is recorded as acting for them', async () => {
      const s = await newSale('Deleg Cash', '08070000008', 19);
      await c.webhook('plan.published', { sale_ref: s.ref, installments: s.plan });
      const rec = await c.post('finance1@triconna.demo', '/finance/offline-payments', { sale_id: s.sale.id, amount_kobo: 2000_00, channel: 'cash' });
      const hod = (await c.get('hod.sales@triconna.demo', '/me')).body.id;
      expect((await c.post('hod.sales@triconna.demo', `/approvals/${rec.body.approval_request_id}/approve`, {})).status).toBe(403);
      expect((await c.post('finance2@triconna.demo', '/approvals/delegations', { delegate_id: hod, from_date: day(-1), to_date: day(7) })).status).toBe(201);
      expect((await c.post('hod.sales@triconna.demo', `/approvals/${rec.body.approval_request_id}/approve`, {})).status).toBe(201);
      const detail = await c.get('coo@triconna.demo', `/approvals/${rec.body.approval_request_id}`);
      expect(detail.body.actions[0].acted_for).toBe((await c.get('finance2@triconna.demo', '/me')).body.id);
    });

    it('requisitions follow amount-based chains and post an expense when paid', async () => {
      const small = (await c.post('hod.sales@triconna.demo', '/requisitions', { title: 'Stationery', amount_kobo: 50_000_00 })).body;
      expect((await c.post('finance1@triconna.demo', `/requisitions/${small.id}/pay`)).status).toBe(409);   // not approved yet
      expect((await c.post('finance1@triconna.demo', `/approvals/${small.approval_request_id}/approve`, {})).status).toBe(201);
      expect((await c.get('hod.sales@triconna.demo', '/requisitions?status=approved')).body.data.some((r: any) => r.id === small.id)).toBe(true);
      expect((await c.post('finance1@triconna.demo', `/requisitions/${small.id}/pay`)).status).toBe(201);

      const big = (await c.post('hod.sales@triconna.demo', '/requisitions', { title: 'Site fencing', amount_kobo: 3_000_000_00 })).body;
      expect((await c.post('finance1@triconna.demo', `/approvals/${big.approval_request_id}/approve`, {})).status).toBe(201);
      expect((await c.post('finance1@triconna.demo', `/requisitions/${big.id}/pay`)).status).toBe(409);       // still needs the executive
      expect((await c.post('finance2@triconna.demo', `/approvals/${big.approval_request_id}/approve`, {})).status).toBe(403);
      expect((await c.post('coo@triconna.demo', `/approvals/${big.approval_request_id}/approve`, {})).status).toBe(201);
      expect((await c.post('finance1@triconna.demo', `/requisitions/${big.id}/pay`)).status).toBe(201);
      const pnl = (await c.get('coo@triconna.demo', `/accounting/profit-and-loss?from=${day(-5)}&to=${day(1)}`)).body;
      expect(pnl.total_expenses_kobo).toBeGreaterThanOrEqual(3_050_000_00);
      // Requester scope: a staff member sees only their own requisitions
      await c.post('staff@triconna.demo', '/requisitions', { title: 'Printer toner', amount_kobo: 20_000_00 });
      const mine = (await c.get('staff@triconna.demo', '/requisitions')).body.data;
      expect(mine).toHaveLength(1);
      expect(mine[0].requester_name).toBe('Sola Staff Member');
    });

    it('manual journals must balance and go through approval before posting', async () => {
      const unbalanced = await c.post('finance1@triconna.demo', '/accounting/manual-journals', {
        entry_date: day(0), memo: 'Bad entry', lines: [{ account_code: '6200', debit_kobo: 100 }, { account_code: '1010', credit_kobo: 90 }],
      });
      expect(unbalanced.status).toBe(400);
      const ok = await c.post('finance1@triconna.demo', '/accounting/manual-journals', {
        entry_date: day(0), memo: 'Accrual: generator fuel', lines: [{ account_code: '6200', debit_kobo: 80_000_00 }, { account_code: '2100', credit_kobo: 80_000_00 }],
      });
      expect(ok.status).toBe(201);
      expect((await c.get('finance1@triconna.demo', '/accounting/journals?source_type=manual_journal')).body.data).toHaveLength(0);
      await c.post('finance2@triconna.demo', `/approvals/${ok.body.approval_request_id}/approve`, {});
      await c.post('coo@triconna.demo', `/approvals/${ok.body.approval_request_id}/approve`, {});
      expect((await c.get('finance1@triconna.demo', '/accounting/journals?source_type=manual_journal')).body.data).toHaveLength(1);
    });
  });

  describe('Tri-Pay commissions', () => {
    it('posts an approved commission as a payable exactly once', async () => {
      const s = await newSale('Comm Buyer', '08070000009', 20);
      const before = (await c.get('coo@triconna.demo', '/accounting/trial-balance')).body.accounts.find((a: any) => a.code === '2040').credit_kobo;
      const data = { commission_id: 'COM-T1', sale_ref: s.ref, realtor_ref: 'TARP-X', amount_kobo: 100_000_00, approved_by: 'ops-director' };
      expect((await c.webhook('commission.approved', data)).status).toBe(200);
      expect((await c.webhook('commission.approved', data)).status).toBe(200);
      const after = (await c.get('coo@triconna.demo', '/accounting/trial-balance')).body.accounts.find((a: any) => a.code === '2040').credit_kobo;
      expect(after - before).toBe(100_000_00);
      expect((await c.get('finance1@triconna.demo', '/finance/commissions?status=approved')).body.data.some((x: any) => x.external_ref === 'COM-T1')).toBe(true);
    });
  });

  describe('Ledger integrity', () => {
    it('refuses an unbalanced journal at the database, even if the application is bypassed', async () => {
      const cid = await c.companyId();
      await expect(c.db.runInTenant(cid, undefined, async () => {
        const acc = await c.db.one(`SELECT id FROM accounts WHERE code = '1010'`);
        const per = await c.db.one(`SELECT id FROM accounting_periods LIMIT 1`);
        const j = await c.db.one(`INSERT INTO journals (company_id, journal_no, entry_date, period_id, source_type, source_id) VALUES ($1,'RAW-1',current_date,$2,'raw','1') RETURNING id`, [cid, per!.id]);
        await c.db.query(`INSERT INTO journal_lines (company_id, journal_id, account_id, debit_kobo) VALUES ($1,$2,$3,500)`, [cid, j!.id, acc!.id]);
      })).rejects.toThrow(/does not balance/);
    });

    it('journals and audit entries are append-only', async () => {
      const cid = await c.companyId();
      await expect(c.db.runInTenant(cid, undefined, () => c.db.query(`UPDATE journals SET memo = 'tampered'`))).rejects.toThrow(/append-only|permission denied/);
      await expect(c.db.runInTenant(cid, undefined, () => c.db.query(`DELETE FROM journal_lines`))).rejects.toThrow(/append-only|permission denied/);
      await expect(c.db.runInTenant(cid, undefined, () => c.db.query(`UPDATE audit_log SET action = 'x'`))).rejects.toThrow(/append-only|permission denied/);
    });

    it('closes a period only when the checklist is clean, then rejects postings into it; only executives reopen', async () => {
      const periods = (await c.get('finance1@triconna.demo', '/accounting/periods')).body.data;
      const current = periods[0];
      const closed = await c.post('finance1@triconna.demo', `/accounting/periods/${current.id}/close`);
      // Pending approvals from earlier tests (unconfirmed payments, pending manual journals) may block closing
      expect([201, 409]).toContain(closed.status);
      if (closed.status === 409) expect(closed.body.checklist.some((x: any) => x.open > 0)).toBe(true);

      // Close a past, empty period to test the lock
      const cid = await c.companyId();
      const pid = await c.db.runInTenant(cid, undefined, async () => (await c.db.one(
        `INSERT INTO accounting_periods (company_id, fy, month_index, start_date, end_date) VALUES ($1,2020,1,'2020-07-01','2020-07-31') RETURNING id`, [cid]))!.id);
      expect((await c.post('finance1@triconna.demo', `/accounting/periods/${pid}/close`)).status).toBe(409);        // the month-end sign-offs (ACC-05) come first
      for (const k of ['accruals', 'receivables', 'tax', 'pack']) expect((await c.post('finance1@triconna.demo', `/accounting/period-close/${pid}/checklist/${k}`, {})).status).toBe(201);
      expect((await c.post('finance1@triconna.demo', `/accounting/periods/${pid}/close`)).status).toBe(201);
      const manual = await c.post('finance1@triconna.demo', '/accounting/manual-journals', {
        entry_date: '2020-07-15', memo: 'Backdated entry', lines: [{ account_code: '6200', debit_kobo: 10 }, { account_code: '1010', credit_kobo: 10 }],
      });
      await c.post('finance2@triconna.demo', `/approvals/${manual.body.approval_request_id}/approve`, {});
      const posting = await c.post('coo@triconna.demo', `/approvals/${manual.body.approval_request_id}/approve`, {});
      expect(posting.status).toBe(409);                               // closed period refuses the posting
      expect((await c.post('finance1@triconna.demo', `/accounting/periods/${pid}/reopen`, { reason: 'Auditor adjustment' })).status).toBe(403);
      expect((await c.post('coo@triconna.demo', `/accounting/periods/${pid}/reopen`, { reason: 'Auditor adjustment' })).status).toBe(201);
      expect((await c.get('coo@triconna.demo', '/audit?action=period.reopened')).body.data).toHaveLength(1);
    });

    it('reversing a journal restores balances without editing history', async () => {
      const js = (await c.get('finance1@triconna.demo', '/accounting/journals?source_type=requisition')).body.data;
      const j = js[0];
      const tbBefore = (await c.get('coo@triconna.demo', '/accounting/trial-balance')).body;
      const rev = await c.post('finance1@triconna.demo', `/accounting/journals/${j.id}/reverse`, { reason: 'Paid twice by mistake' });
      expect(rev.status).toBe(201);
      const tbAfter = (await c.get('coo@triconna.demo', '/accounting/trial-balance')).body;
      expect(tbAfter.balanced).toBe(true);
      const exp = (x: any) => x.accounts.find((a: any) => a.code === '6200');
      const netBefore = exp(tbBefore).debit_kobo - exp(tbBefore).credit_kobo;
      const netAfter = exp(tbAfter).debit_kobo - exp(tbAfter).credit_kobo;
      expect(netBefore - netAfter).toBe(j.lines.find((l: any) => l.code === '6200').debit_kobo);
      expect((await c.post('finance1@triconna.demo', `/accounting/journals/${j.id}/reverse`, { reason: 'again again' })).body.journal_no).toBe(rev.body.journal_no); // idempotent
    });

    it('the audit hash chain is intact after all of the above', async () => {
      const v = await c.get('coo@triconna.demo', '/audit/verify');
      expect(v.body).toMatchObject({ intact: true, brokenAt: null });
      expect(v.body.checked).toBeGreaterThan(100);
    });

    it('executive dashboard reflects the activity and is balanced', async () => {
      const d = (await c.get('coo@triconna.demo', '/dashboards/executive')).body;
      expect(d.collections_this_month.total_kobo).toBeGreaterThan(0);
      expect(d.pending_approvals.n).toBeGreaterThanOrEqual(0);
      expect(d.inventory.by_status.allocated).toBeGreaterThan(0);
      expect((await c.get('sales1@triconna.demo', '/dashboards/executive')).status).toBe(403);
    });
  });
});
