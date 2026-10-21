# Tri-OP Management System: backend

Backend and web interface for **Tri-OP**, the operating system for Triconna Real Estate (sales, property inventory, finance and accounting, HR, operations and more). The interface is in [`frontend/`](frontend/README.md): the approved prototype, split into one file per page and served at `/app`. It reads and saves everything through this API; the few screens the API does not support yet say so on the page (see [`frontend/STATUS.md`](frontend/STATUS.md)).

Source documents: Developer Brief & Scope of Work (TRC-OPS-SPEC-001) and the Product Requirements Document. The full build plan is in [`docs/backend-plan.md`](docs/backend-plan.md); the Tri-Pay integration draft is in [`docs/integration-contract-tripay.md`](docs/integration-contract-tripay.md).

## Run it

```bash
npm install
npm run dev          # builds, then starts on :3000 in demo mode with synthetic seed data
npm test             # 396 tests against an in-memory Postgres
```

Open <http://localhost:3000/app/> for the web interface, <http://localhost:3000/> for the preview page, or <http://localhost:3000/docs> for the interactive API explorer. Demo logins are listed on the preview page (password `TriOP-Demo-2026!`).

| Variable | Purpose |
|---|---|
| `DATABASE_URL` | PostgreSQL connection string. **If unset, an embedded in-memory database is used** (tests and preview). |
| `DEMO_MODE=true` | Seeds synthetic demo data, shows demo logins and enables the Tri-Pay simulator. Never set in production. |
| `MFA_ENFORCE=false` | Turns off mandatory 2FA (demo only). Executive, Finance, HR and Admin roles must use 2FA otherwise. |
| `JWT_SECRET` | Signing key for access tokens. **Required in production.** |
| `INBOUND_EMAIL_SECRET` | Shared secret the mail provider sends with each inbound email (`POST /integrations/email/inbound`). |
| `DATA_ENCRYPTION_KEY` | Key for encrypting salary, ID and bank data. **Required in production; losing it makes that data unreadable.** |
| `TRIPAY_WEBHOOK_SECRET`, `TRIPAY_BASE_URL`, `TRIPAY_API_KEY` | Tri-Pay integration. Without `TRIPAY_BASE_URL`, outbound messages go to an in-memory stub. |

## How it is built

A NestJS modular monolith on PostgreSQL. The rules that matter most are enforced in the database as well as the code:

- **Multi-company isolation:** every business table has `company_id` and a row-level-security policy; each request runs in one transaction as a non-owner database role with the company set. No company set means no rows.
- **Roles and permissions are data:** per module and action, with data scopes (own, team, department, company). Default-deny, enforced in the API.
- **Money is integer kobo.** The ledger is double-entry and append-only (the database rejects updates and deletes and any journal that does not balance); corrections are reversing journals; closed periods refuse postings.
- **Approvals engine:** chains per document type and amount, maker-checker (you cannot approve what you raised), delegation, comments required to reject.
- **Audit log:** append-only and hash-chained; `GET /audit/verify` proves nothing was altered.
- **Tri-Pay:** signed, idempotent inbound webhooks; a transactional outbox with retries for outbound messages.

```
src/
  platform/    auth (2FA, sessions), rbac, audit, approvals, notifications, numbering, outbox, jobs, admin
  modules/     inventory, crm, finance (ledger, payments, collections), tasks, dashboards
  integrations/tripay/
  db/migrations/   forward-only SQL (schema, RLS, triggers)
  seed/        synthetic demo data
test/          end-to-end tests
```

## Status against the Brief

Legend: ✅ working and tested · 🟡 partly built · ⬜ not started

| Module | Status | Notes |
|---|---|---|
| Platform: tenancy, RBAC, approvals, audit, numbering, notifications (PLT-01, 07, 08) | ✅ | Notifications are in-app only so far; email and SMS providers are not chosen yet. |
| Platform: admin console API, search, data admin, documents/PDF (PLT-02–06) | 🟡 | Users, roles, departments, companies, settings, approval chains done. No global search, recycle bin, PDF templates yet. |
| Property inventory (INV) | 🟡 | INV-01–04 done; grid data for INV-06. Missing: document templates (07), title tracking (08), inspection booking (09), plan-template sync (05). |
| Sales & CRM (CRM) | 🟡 | Capture (form, CSV, manual, realtor), duplicates, pipeline, assignment and reassignment, client 360, lead→sale conversion. Missing: sales targets (08), KYC documents, WhatsApp. |
| Finance & accounting (FIN, ACC) | 🟡 | Payments from Tri-Pay, offline payments with second officer, ledger, aged receivables, collections tasks, commissions, requisitions, manual journals, period close, trial balance, P&L, balance sheet. Missing: invoices (FIN-05), budgets, AP/AR, bank reconciliation, tax, exports. |
| Tasks, projects and operations (OPS) | ✅ | Projects with owner, team, milestones and reusable templates; tasks with subtasks, checklists, comments with @mentions, followers, attachments (by reference), dependencies and a full activity history; list, Kanban, calendar and Gantt data (with critical path) and saved views; My Work; recurring tasks; reminders and escalation to line manager then head of department; time tracking with weekly timesheets approved by the line manager; workload against leave and holidays; issues; delivery and project-status reports; Zoho Projects CSV import. Not built: development projects per estate with contractors and budgets (OPS-13), asset register (OPS-14), facility requests (OPS-15), all marked P3 in the Brief. |
| Dashboards (DSH) | 🟡 | Executive, sales and personal dashboards with drill-down. Missing: department dashboard, exports, scheduled reports. |
| Realtor network (RLT) | ✅ | Form A with locked source attribution, pipeline and onboarding checklist, events with attendance and reminders, induction through Tri-Pay, stall follow-ups, bulk messages, recruitment and Consultant reports. Realtor network view (RLT-08) is a Tri-Pay screen. Message delivery waits for the SMS/email providers. |
| HR and administration (HR) | 🟡 | Employee records linked to logins, salary/ID/bank data encrypted and limited to HR and executives, document vault with expiry alerts, leave with line-manager approval and team calendar, org chart, onboarding/offboarding checklists that create tasks, clock in/out with lateness, office verification and approved corrections, daily and monthly attendance reports, announcements with read receipts, payroll input export. Missing: biometric import (P2), exit access control slips (HR-08), training history on the profile (HR-09), file upload (documents store a storage reference until object storage is chosen). |
| Customer experience (CX) | ✅ | Tickets from email, phone, walk-in and Tri-Pay, linked to the client 360 and plot; SLA clocks with business hours that pause while waiting for the client; breach and at-risk alerts with escalation to the supervisor, then the executive; auto-close; CSAT after closing; NPS and milestone messages to clients at allocation, full payment and documents ready; dashboard and reports. Message delivery waits for the SMS/email providers; the knowledge base and live chat from the PRD are not in the Brief and are not built. |
| Performance management (PRF) | ✅ | KPI library tied to live system data (sales, collections, tasks, attendance, tickets, CSAT, realtors, time) or entered by hand, assigned by role with weights; monthly/quarterly targets per person or department; traffic-light scorecards judged against the pace expected so far in the period; department scorecards and a company overview; sales targets per officer and team (CRM-08, also on the sales dashboard); alerts to the line manager for underperformance and missed deadlines, once per person and period. Not built: appraisal cycles (PRF-03, P3). |
| Departmental reporting (RPT) | ✅ | Report templates built as forms (follow-up items, text, numbers, figures tables, declaration), with the weekly, monthly and annual departmental reports ready-made; reports raised automatically each period for department heads (or named roles/people), with deadlines; draft → submit → accept/return by the line manager (else department head, else a company executive); every decision kept; reminders, overdue notices and escalation; the register of who owes what, when it arrived and whether it was late (replaces TR-OPS-REG-001); figures pre-filled from system data (P2), open follow-ups carried forward from the last report, and ad-hoc requests. Not built: the executive digest (P3). |
| Learning & development (LND) | ✅ | Quarterly programmes with a cohort (everyone, departments, roles or named people) and weighted continuous assessment; sessions with invitations, RSVP, reschedule/cancel notices and attendance; materials by link and a required reading list; assignments with late handling and marking; question banks (single choice, multiple answer, short answer); timed, randomised assessments with server-kept clocks, automatic marking, manual marking of short answers and results rules; per-person training record and quarter results; certificates; reminders; training attendance and results feed the performance scorecards. Not built: uploading files (materials and submissions are links), the shared calendar service with Realtor events (sessions have their own calendar feed). |
| Team chat (CHAT) | ✅ | Public, private, direct and group conversations; standing #general, #announcements (management post, anyone replies in a thread) and a channel per department kept in step with the org chart (leavers and transfers handled); threads, edits with history, soft deletes, reactions, pins, @mentions and notifications, mute, unread counts and read state; records (task, project, ticket, lead) shared into a conversation without granting access; message → task; search that honours membership; presence that follows clock-in; admin export (JSON/CSV, never direct or group chats), retention by channel or company, and revoking a leaver's access. No external guests. Not built: live push delivery (clients sync by sequence number for now; WebSocket/SSE arrives with the frontend), Slack history import (P2), calls (P3), file upload (attachments are links). |
| Files, email and SMS (platform) | ✅ | Private file uploads (PDF, images, Office, CSV, text, ZIP) checked by content, kept on disk or in any S3-compatible store, served only to people who may open the record they are attached to; attachments wired into tasks, HR documents, payment proofs, chat and learning. Email by SMTP or SendGrid and SMS by Termii, Africa's Talking or Twilio, with a delivery queue, retries, bounce and complaint suppression, per-person notification preferences and an admin test/status page. See `docs/files-email-sms.md`. Not verified against live providers; not built: virus scanning, Termii delivery reports. |


## Preview deployment

The preview runs this code with the embedded demo database, so **its data is synthetic and resets when the server restarts**. To keep data permanently, set `DATABASE_URL` to a managed PostgreSQL database; migrations run automatically on start.

Ways to host it (all read the repo's `master` branch):

- **Render:** *New → Blueprint*, pick this repo; `render.yaml` sets everything up. The URL it gives you shows the preview page and `/docs`.
- **Any container host** (Fly.io, Railway, Azure/AWS container services): build the `Dockerfile`, set `DEMO_MODE=true`, `MFA_ENFORCE=false`, `JWT_SECRET`.
- **Vercel:** `vercel.json` and `api/index.js` are included. Note that serverless instances each hold their own demo database, so a container host is the better choice for a shared preview.
