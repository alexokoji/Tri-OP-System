# Tri-OP Management System: backend

Backend and web interface for **Tri-OP**, the operating system for Triconna Real Estate (sales, property inventory, finance and accounting, HR, operations and more). The interface is in [`frontend/`](frontend/README.md): the approved prototype, split into one file per page and served at `/app`. It reads and saves everything through this API; the few screens the API does not support yet say so on the page (see [`frontend/STATUS.md`](frontend/STATUS.md)).

Source documents: Developer Brief & Scope of Work (TRC-OPS-SPEC-001) and the Product Requirements Document. The full build plan is in [`docs/backend-plan.md`](docs/backend-plan.md); the Tri-Pay integration draft is in [`docs/integration-contract-tripay.md`](docs/integration-contract-tripay.md).

## Run it

```bash
npm install
npm run dev          # builds, then starts on :3000 in demo mode with synthetic seed data
npm test             # backend tests against an in-memory Postgres
```

Open <http://localhost:3000/> for the web interface, <http://localhost:3000/preview> for the preview page, or <http://localhost:3000/docs> for the interactive API explorer. Demo logins are listed on the preview page (password `TriOP-Demo-2026!`).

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

Every requirement in the Developer Brief (P1, P2 and P3) is built, backend and screen. What remains are the limits listed in [`frontend/STATUS.md`](frontend/STATUS.md), and the parts the Brief assigns to Tri-Pay (client payments and receipts, payment-plan templates and prices, realtor levels, commission calculation and approval), which Tri-OP receives, posts to the ledger and shows on embedded screens.

| Module | Built |
|---|---|
| Platform (PLT) | Tenancy, roles and permissions as data, approvals with delegation, audit log (hash-chained), numbering with editable sequences, notifications by in-app, email and SMS, files; branded document templates with server PDF, QR code, an issued-document register and public verification; lookup lists; editable company settings; API tokens; data administration (imports with dry run, the three migration importers from the Brief's section 8.3, integrity checks, recycle bin, client merge, exports, company snapshot); scheduled email reports |
| Property inventory (INV) | Estates, blocks and plots that can be added, edited and removed from the screen (unused ones can be deleted, used ones are kept), status lifecycle with history, timed reservations, no double allocation, plans and prices synced from Tri-Pay, colour grid, survey-plan layout map with placed plots, branded letters, title-document tracking per plot (moves the plot to Documented and notifies the client), site inspections with calendar, officer and outcome, plot transfer, restructure and revocation with approval, ledger effects and Tri-Pay updates |
| Sales and CRM (CRM) | Lead capture (form, CSV, manual, realtor), duplicates, pipeline, assignment and reassignment, client 360, lead to sale conversion, targets, call list and logging of calls, SMS and notes, soft delete |
| Finance and accounting (FIN, ACC) | Payments from Tri-Pay, offline payments with a second officer, ledger, aged receivables, collections with follow-up log, reminders and escalation, commissions payout, requisitions with quotes and limits, invoices with sequential numbers, VAT and receipts, departmental budgets against actual, vendors, bills and scheduled payments, bank accounts with statement import and reconciliation, manual journals, period close with checklist and reopen requests, trial balance, P&L, balance sheet, cash flow and group consolidation, VAT and WHT with remittances, payroll journal, fixed assets with depreciation and assignment |
| Tasks, projects and operations (OPS) | Projects, tasks, views incl. Gantt with critical path, recurring tasks, escalation, time tracking and timesheets, workload, issues, reports, Zoho import, development projects per estate with contractors, costs and site photos, facility requests, asset register |
| Realtor network (RLT) | Form A (with home address), pipeline, onboarding checklist, events, induction through Tri-Pay, follow-up, bulk messages, source corrections with approval, recruitment and consultant reports |
| HR and administration (HR) | Employee records with protected data, document vault, leave, org chart, onboarding and offboarding, attendance with corrections, biometric log import, announcements, payroll export, exit access control (slips, cards, clearances, exceptions, compliance report), training history on the profile |
| Customer experience (CX) | Client records (personal details, contact, NIN and other ID kept encrypted, next of kin, notes; add, edit and view), tickets, SLA clocks with escalation, CSAT, NPS, milestone messages, reports |
| Performance (PRF) | KPI library tied to live data, scorecards, targets, alerts, appraisal cycles with self-review, manager review and calibration |
| Departmental reporting (RPT) | Report templates, workflow with deadlines and escalation, register, figures pre-filled with extra rows, executive weekly digest |
| Learning and development (LND) | Programmes, sessions with RSVP and attendance, assignments, timed assessments, paper exam scores, import of past results, continuous assessment, reading list assigned to people, certificates, reminders |
| Tri-Connect, team chat (CHAT) | Channels, direct and group messages, threads, reactions, pins, mentions, files, search, presence, do-not-disturb, sharing tasks, tickets, leads, clients and sales, message to task, administration, Slack history import, calls through a one-click Zoho Meeting link posted in the chat (made through the Zoho Meeting API when configured, otherwise the person's saved meeting room), a document viewer for attachments and HR documents |
| Dashboards (DSH) | Executive, sales, department and personal dashboards with drill-down, filters and exports, scheduled reports by email |
| Files, email and SMS | Private file uploads served only to people who may open the record; email by SMTP or SendGrid; SMS by Termii, Africa's Talking or Twilio; delivery queue, retries and suppression. WhatsApp Business (Meta Cloud API or Twilio) with approved templates, inbound replies logged on the client or realtor, opt-outs, bulk messages to realtors and a notification channel. Google Drive links on clients, plots, sales, tickets, projects and employee documents. Not verified against live providers. See `docs/files-email-sms.md` and `docs/channels.md` |

The web interface in [`frontend/`](frontend/README.md) covers all of the above and is served at the site address (`/`; the old `/app` address redirects there).

## Putting it online (preview for a client)

The app is one container: the API, and the web interface at `/`. Data is synthetic when `DEMO_MODE=true` (sample company, people and records are created on the first start, and the sign-in page lists the demo accounts).

**Use a real PostgreSQL database (`DATABASE_URL`).** Without one the server uses an embedded database that lives inside the process: it needs about 700 MB of memory and its data is lost on every restart or redeploy. With PostgreSQL the server uses about 170 to 230 MB, starts in a few seconds, and keeps its data. This path has been checked with a clean production install against PostgreSQL 16 as an ordinary database owner (not a superuser) with the right to create one role (`CREATEROLE`), through a full page-by-page test for every demo role and a restart that kept the data and did not duplicate the demo content. The database user must be allowed to create the `triop_app` role on the first start; if your host's user cannot, the first start stops with a role error.

- **Your own AWS account (recommended for a month of client testing, and for go-live):** `deploy/aws/` runs the app, PostgreSQL and automatic HTTPS on one small server, with nightly backups to S3, one-command updates and a first-install command for real (non-demo) data. Follow [`docs/deploy-aws.md`](docs/deploy-aws.md) from the first step. It also covers keeping the AWS bill at or near zero and moving the system to Triconna's own AWS account.
- **Render (easiest):** *New → Blueprint*, pick this repository (it reads `master`). `render.yaml` creates the web service and a free PostgreSQL database, wires them together, generates secrets, and starts with `DEMO_MODE=false` and `MFA_ENFORCE=false` for testing with your own accounts. After the first deploy, run `npm run build` locally and use the database's External URL as `DATABASE_URL` to run `node dist/src/cli/first-install.js --company-name "Triconna Real Estate" --company-code TRC --admin-name "Your Name" --admin-email you@example.com`. This creates the company, roles, departments, and initial Super Administrator; sign in at `/app/` and create tester accounts under **Admin > Users**. Keep the External URL private and do not commit it. The database user must be allowed to create the `triop_app` role. Render's free web service sleeps after 15 minutes idle, and its free database expires after 30 days; uploaded files need S3-compatible storage to persist across deploys.
- **Any container host** (Fly.io, Railway, Azure or AWS container services): build the `Dockerfile`, add a PostgreSQL database, and set `DATABASE_URL`, `DEMO_MODE=true`, `MFA_ENFORCE=false`, `JWT_SECRET` and `DATA_ENCRYPTION_KEY` (long random strings), plus `TRIPAY_WEBHOOK_SECRET`.
- **Vercel is not recommended:** `vercel.json` is included for a quick API check, but serverless instances each start their own database and the app's background jobs (reminders, scheduled reports, WhatsApp delivery) need a long-running process.

For production (real data), set `DEMO_MODE` off, `MFA_ENFORCE` on, real secrets, and the storage, email and SMS settings in `docs/files-email-sms.md` and `docs/channels.md`. Keep `DATA_ENCRYPTION_KEY` safe: losing it makes the encrypted salary, ID and bank data unreadable.
