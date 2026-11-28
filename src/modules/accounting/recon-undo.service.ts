import { ConflictException, Injectable, NotFoundException, OnModuleInit, UnprocessableEntityException } from '@nestjs/common';
import { DbService } from '../../db/db.service';
import { AuditService } from '../../platform/audit/audit.service';
import { ApprovalsService } from '../../platform/approvals/approvals.service';
import { AuthUser } from '../../platform/auth/auth.types';

/**
 * Undoing a reconciliation sign-off (QuickBooks "undo reconciliation"). A sign-off is evidence, so it is never deleted: a request goes to an executive,
 * and when approved the sign-off is marked void, with who and why, and stays in the history. Only the latest sign-off of a bank account can be undone.
 */
@Injectable()
export class ReconUndoService implements OnModuleInit {
  constructor(private db: DbService, private audit: AuditService, private approvals: ApprovalsService) {}

  onModuleInit() {
    this.approvals.register('reconciliation_undo', {
      onApproved: async (req) => {
        const r = await this.db.one<any>(`SELECT * FROM reconciliation_undo_requests WHERE id = $1 FOR UPDATE`, [req.doc_id]);
        if (!r || r.status !== 'pending') return;
        await this.db.query(`UPDATE bank_reconciliations SET voided_at = now(), voided_by = $2, void_reason = $3 WHERE id = $1 AND voided_at IS NULL`, [r.reconciliation_id, r.requested_by, r.reason]);
        await this.db.query(`UPDATE reconciliation_undo_requests SET status = 'approved', decided_at = now() WHERE id = $1`, [r.id]);
        await this.audit.record({ action: 'bank_reconciliation.voided', entity: 'bank_reconciliation', entityId: r.reconciliation_id, meta: { request_id: r.id, reason: r.reason, requested_by: r.requested_by } });
      },
      onRejected: async (req, comment) => { await this.db.query(`UPDATE reconciliation_undo_requests SET status = 'rejected', decision_note = $2, decided_at = now() WHERE id = $1`, [req.doc_id, comment ?? null]); },
      onReturned: async (req, comment) => { await this.db.query(`UPDATE reconciliation_undo_requests SET status = 'returned', decision_note = $2, decided_at = now() WHERE id = $1`, [req.doc_id, comment ?? null]); },
    });
  }

  async request(reconciliationId: string, reason: string, user: AuthUser) {
    if (!reason?.trim() || reason.trim().length < 5) throw new UnprocessableEntityException('Say why the sign-off must be undone');
    const rec = await this.db.one<any>(`SELECT r.*, b.name AS bank_name FROM bank_reconciliations r JOIN bank_accounts b ON b.id = r.bank_account_id WHERE r.id = $1 FOR UPDATE`, [reconciliationId]);
    if (!rec) throw new NotFoundException('Sign-off not found');
    if (rec.voided_at) throw new ConflictException('This sign-off was already undone');
    const later = await this.db.one(`SELECT 1 FROM bank_reconciliations WHERE bank_account_id = $1 AND voided_at IS NULL AND (signed_off_at > $2 OR (signed_off_at = $2 AND id <> $3))`, [rec.bank_account_id, rec.signed_off_at, rec.id]);
    if (later) throw new ConflictException('Only the latest sign-off of a bank account can be undone. Undo the later one first.');
    const open = await this.db.one(`SELECT 1 FROM reconciliation_undo_requests WHERE reconciliation_id = $1 AND status = 'pending'`, [rec.id]);
    if (open) throw new ConflictException('A request to undo this sign-off is already waiting for approval');
    const row = await this.db.one<any>(`INSERT INTO reconciliation_undo_requests (company_id, reconciliation_id, reason, requested_by) VALUES ($1,$2,$3,$4) RETURNING *`, [this.db.companyId, rec.id, reason.trim(), user.id]);
    const req = await this.approvals.submit({ docType: 'reconciliation_undo', docId: row.id, title: `Undo reconciliation: ${rec.bank_name} as at ${String(rec.as_of).slice(0, 10)}`, amountKobo: 0, payload: { bank: rec.bank_name, as_of: String(rec.as_of).slice(0, 10), reason: reason.trim() } }, user);
    await this.audit.record({ action: 'bank_reconciliation.undo_requested', entity: 'bank_reconciliation', entityId: rec.id, meta: { request_id: row.id, reason: reason.trim() } });
    return { ...row, approval_request_id: req.id };
  }

  list() {
    return this.db.rows(
      `SELECT q.*, r.as_of, b.name AS bank_account_name, u.full_name AS requested_by_name FROM reconciliation_undo_requests q JOIN bank_reconciliations r ON r.id = q.reconciliation_id
         JOIN bank_accounts b ON b.id = r.bank_account_id LEFT JOIN users u ON u.id = q.requested_by ORDER BY q.created_at DESC LIMIT 100`);
  }
}
