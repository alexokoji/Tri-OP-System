import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { DbService } from '../../db/db.service';
import { today } from '../../common/util';
import { AuditService } from '../audit/audit.service';
import { AuthUser } from '../auth/auth.types';
import { NotificationsService } from '../notifications/notifications.service';

export interface ApprovalRequest {
  id: string; doc_type: string; doc_id: string; title: string; amount_kobo: number; requested_by: string;
  steps: { name: string; role?: string; perm?: string; line_manager?: boolean }[]; current_step: number; status: string; payload: any;
}
export interface ApprovalHandler {
  onApproved(req: ApprovalRequest): Promise<void>;
  onRejected?(req: ApprovalRequest, comment?: string): Promise<void>;
  onReturned?(req: ApprovalRequest, comment?: string): Promise<void>;
}

/**
 * Multi-step approvals configured per document type and amount band (data, not code).
 * Rules: the requester can never approve their own request (maker-checker); an approver on leave can
 * delegate; every decision is audited and notified. Domain modules register a handler per doc type.
 */
@Injectable()
export class ApprovalsService {
  private handlers = new Map<string, ApprovalHandler>();
  constructor(private db: DbService, private audit: AuditService, private notifications: NotificationsService) {}

  register(docType: string, h: ApprovalHandler) { this.handlers.set(docType, h); }

  async submit(input: { docType: string; docId: string; title: string; amountKobo: number; payload?: unknown }, requester: { id: string }) {
    const chain = await this.db.one<{ steps: any[] }>(
      `SELECT steps FROM approval_chains WHERE doc_type = $1 AND active AND min_amount_kobo <= $2
          AND (max_amount_kobo IS NULL OR $2 < max_amount_kobo) ORDER BY min_amount_kobo DESC LIMIT 1`, [input.docType, input.amountKobo]);
    if (!chain) throw new UnprocessableEntityException(`No approval chain is configured for ${input.docType}`);
    const req = await this.db.one<ApprovalRequest>(
      `INSERT INTO approval_requests (company_id, doc_type, doc_id, title, amount_kobo, requested_by, steps, payload)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [this.db.companyId, input.docType, input.docId, input.title, input.amountKobo, requester.id, JSON.stringify(chain.steps), JSON.stringify(input.payload ?? {})]);
    await this.audit.record({ action: 'approval.submitted', entity: input.docType, entityId: input.docId, after: { request_id: req!.id, amount_kobo: input.amountKobo } });
    await this.notifyStep(req!);
    return req!;
  }

  /**
   * Would this person's own roles cover every step of the chain that applies? A finance officer entering a supplier is the approver for suppliers,
   * so there is nobody to wait for: the caller records the document as approved straight away (and says so in the audit trail).
   */
  async coversChain(docType: string, amountKobo: number, user: Pick<AuthUser, 'roles' | 'perms'>): Promise<boolean> {
    const chain = await this.db.one<{ steps: any[] }>(
      `SELECT steps FROM approval_chains WHERE doc_type = $1 AND active AND min_amount_kobo <= $2 AND (max_amount_kobo IS NULL OR $2 < max_amount_kobo) ORDER BY min_amount_kobo DESC LIMIT 1`, [docType, amountKobo]);
    return !!chain?.steps?.length && chain.steps.every((st) => !st.line_manager && ApprovalsService.holds(user, st));
  }

  /** A step with a permission (module.action) is for anyone whose roles grant it, so it can be switched on or off per role in Admin → Roles; otherwise it is for holders of the role. */
  static holds(user: Pick<AuthUser, 'roles' | 'perms'>, step: { role?: string; perm?: string }): boolean {
    if (step.perm) { const [m, a] = step.perm.split('.'); return !!user.perms?.[m]?.[a]; }
    return !!step.role && user.roles.includes(step.role);
  }

  /** The role keys whose grants include a permission (for notifications and delegations). */
  private async rolesWith(perm: string): Promise<string[]> {
    const [m, a] = perm.split('.');
    return (await this.db.rows<{ key: string }>(`SELECT DISTINCT r.key FROM roles r JOIN role_permissions rp ON rp.role_id = r.id WHERE rp.module = $1 AND rp.action = $2`, [m, a])).map((r) => r.key);
  }

  private async notifyStep(req: ApprovalRequest) {
    const step = req.steps[req.current_step];
    if (!step) return;
    const n = { type: 'approval.requested', title: `Approval needed: ${req.title}`, body: `${step.name}`, critical: true,
      link: { approval_id: req.id, doc_type: req.doc_type, doc_id: req.doc_id } };
    const mgr = step.line_manager ? await this.managerOf(req.requested_by) : null;
    if (mgr) await this.notifications.notify([mgr], n);
    else if (step.perm) { for (const key of await this.rolesWith(step.perm)) await this.notifications.notifyRole(key, n); }
    else if (step.role) await this.notifications.notifyRole(step.role, n);
  }

  private async managerOf(userId: string): Promise<string | null> {
    return (await this.db.one<{ line_manager_id: string | null }>(`SELECT line_manager_id FROM users WHERE id = $1`, [userId]))?.line_manager_id ?? null;
  }

  /**
   * Is `user` allowed to act on this step? A line-manager step is for the requester's own manager (or someone the
   * manager delegated to); if the requester has no manager it falls back to the step's role. A role step is for
   * holders of the role, or their active delegates.
   */
  async actingFor(user: AuthUser, step: { role?: string; perm?: string; line_manager?: boolean }, req: { requested_by: string }): Promise<{ allowed: boolean; forUser?: string }> {
    if (step.line_manager) {
      const mgr = await this.managerOf(req.requested_by);
      if (mgr) {
        if (mgr === user.id) return { allowed: true };
        const d = await this.db.one(`SELECT 1 FROM delegations WHERE delegator_id = $1 AND delegate_id = $2 AND $3::date BETWEEN from_date AND to_date LIMIT 1`, [mgr, user.id, today()]);
        return d ? { allowed: true, forUser: mgr } : { allowed: false };
      }
    }
    if (!step.role && !step.perm) return { allowed: false };
    if (ApprovalsService.holds(user, step)) return { allowed: true };
    const keys = step.perm ? await this.rolesWith(step.perm) : [step.role!];
    const d = await this.db.one<{ delegator_id: string }>(
      `SELECT d.delegator_id FROM delegations d
         JOIN user_roles ur ON ur.user_id = d.delegator_id JOIN roles r ON r.id = ur.role_id
        WHERE d.delegate_id = $1 AND r.key = ANY($2::text[]) AND $3::date BETWEEN d.from_date AND d.to_date LIMIT 1`, [user.id, keys, today()]);
    return d ? { allowed: true, forUser: d.delegator_id } : { allowed: false };
  }

  /**
   * The person who raised a document edits it before it is approved: the waiting request is closed (kept in the history, marked returned for the edit)
   * and a new one is raised for the new details, so the approval chain always matches what is being approved. The document's own handlers do not run.
   */
  async restart(input: { docType: string; docId: string; title: string; amountKobo: number; payload?: unknown }, requester: { id: string }, note = 'Edited by the requester and sent again') {
    const open = await this.db.rows<any>(`SELECT id, current_step FROM approval_requests WHERE doc_type = $1 AND doc_id = $2 AND status = 'pending' FOR UPDATE`, [input.docType, input.docId]);
    for (const r of open) {
      await this.db.query(`INSERT INTO approval_actions (company_id, request_id, step, actor_id, decision, comment) VALUES ($1,$2,$3,$4,'return',$5)`, [this.db.companyId, r.id, r.current_step, requester.id, note]);
      await this.db.query(`UPDATE approval_requests SET status = 'returned', decided_at = now() WHERE id = $1`, [r.id]);
    }
    return this.submit(input, requester);
  }

  async decide(id: string, decision: 'approve' | 'reject' | 'return', comment: string | undefined, user: AuthUser) {
    const req = await this.db.one<ApprovalRequest>(`SELECT * FROM approval_requests WHERE id = $1 FOR UPDATE`, [id]);
    if (!req) throw new NotFoundException('Approval request not found');
    if (req.status !== 'pending') throw new ConflictException(`Request is already ${req.status}`);
    if (req.requested_by === user.id) throw new ForbiddenException('You cannot decide a request you raised (maker-checker)');
    const step = req.steps[req.current_step];
    const act = await this.actingFor(user, step, req);
    if (!act.allowed) throw new ForbiddenException(step.line_manager ? 'This step is for the requester\'s line manager' : step.perm ? 'This step needs the permission to approve it (Admin → Roles)' : `This step needs the ${step.role} role`);
    if (act.forUser && act.forUser === req.requested_by) throw new ForbiddenException('The delegator raised this request');
    if (decision !== 'approve' && !comment) throw new BadRequestException('A comment is required when rejecting or returning');

    await this.db.query(
      `INSERT INTO approval_actions (company_id, request_id, step, actor_id, acted_for, decision, comment) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [this.db.companyId, id, req.current_step, user.id, act.forUser ?? null, decision, comment ?? null]);

    const h = this.handlers.get(req.doc_type);
    let status = 'pending';
    if (decision === 'approve') {
      if (req.current_step + 1 < req.steps.length) {
        req.current_step += 1;
        await this.db.query(`UPDATE approval_requests SET current_step = $2 WHERE id = $1`, [id, req.current_step]);
        await this.notifyStep(req);
      } else {
        status = 'approved';
      }
    } else status = decision === 'reject' ? 'rejected' : 'returned';

    if (status !== 'pending') {
      await this.db.query(`UPDATE approval_requests SET status = $2, decided_at = now() WHERE id = $1`, [id, status]);
      req.status = status;
      if (status === 'approved') await h?.onApproved(req);
      else if (status === 'rejected') await h?.onRejected?.(req, comment);
      else await h?.onReturned?.(req, comment);
      await this.notifications.notify([req.requested_by], {
        type: `approval.${status}`, title: `${req.title}: ${status}`, body: comment, critical: true,
        link: { approval_id: id, doc_type: req.doc_type, doc_id: req.doc_id },
      });
    }
    await this.audit.record({ action: `approval.${decision}`, entity: req.doc_type, entityId: req.doc_id,
      meta: { request_id: id, step: step.name, comment, acted_for: act.forUser ?? null, result: status } });
    return { id, status, current_step: req.current_step };
  }

  /** Requests currently waiting for this user (holding the role or a delegation), excluding their own. */
  async inbox(user: AuthUser) {
    const pending = await this.db.rows<ApprovalRequest & { requester_name: string }>(
      `SELECT a.*, u.full_name AS requester_name FROM approval_requests a JOIN users u ON u.id = a.requested_by
        WHERE a.status = 'pending' AND a.requested_by <> $1 ORDER BY a.created_at`, [user.id]);
    const out: ApprovalRequest[] = [];
    for (const r of pending) {
      const step = r.steps[r.current_step];
      if ((await this.actingFor(user, step, r)).allowed) out.push(r);
    }
    return out;
  }
}
