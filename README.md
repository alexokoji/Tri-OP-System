# Tri-OP Management System: backend

Backend and web interface for **Tri-OP**, the operating system for Triconna Real Estate (sales, property inventory, finance and accounting, HR, operations and more). The interface is in [`frontend/`](frontend/README.md): the approved prototype, split into one file per page and served at `/app`. It reads and saves everything through this API; the few screens the API does not support yet say so on the page (see [`frontend/STATUS.md`](frontend/STATUS.md)).

Source documents: Developer Brief & Scope of Work (TRC-OPS-SPEC-001) and the Product Requirements Document. The full build plan is in [`docs/backend-plan.md`](docs/backend-plan.md); the Tri-Pay integration draft is in [`docs/integration-contract-tripay.md`](docs/integration-contract-tripay.md).

## Run it

```bash
npm install
npm run dev          # builds, then starts on :3000 in demo mode with synthetic seed data
npm test             # backend tests against an in-memory Postgres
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

Every requirement in the Developer Brief (P1, P2 and P3) is built, backend and screen. What remains are the limits listed in [`frontend/STATUS.md`](frontend/STATUS.md), and the parts the Brief assigns to Tri-Pay (client payments and receipts, payment-plan templates and prices, realtor levels, commission calculation and approval), which Tri-OP receives, posts to the ledger and shows on embedded screens.

| Module | Built |
|---|---|
| Platform (PLT) | Tenancy, roles and permissions as data, approvals with delegation, audit log (hash-chained), numbering with editable sequences, notifications by in-app, email and SMS, files; branded document templates with server PDF, QR code, an issued-document register and public verification; lookup lists; editable company settings; API tokens; data administration (imports with dry run, the three migration importers from the Brief's section 8.3, integrity checks, recycle bin, client merge, exports, company snapshot); scheduled email reports |
| Property inventory (INV) | Estates, blocks and plots, status lifecycle with history, timed reservations, no double allocation, plans and prices synced from Tri-Pay, colour grid, survey-plan layout map with placed plots, branded letters, title-document tracking per plot (moves the plot to Documented and notifies the client), site inspections with calendar, officer and outcome, plot transfer, restructure and revocation with approval, ledger effects and Tri-Pay updates |
| Sales and CRM (CRM) | Lead capture (form, CSV, manual, realtor), duplicates, pipeline, assignment and reassignment, client 360, lead to sale conversion, targets, call list and logging of calls, SMS and notes, soft delete |
| Finance and accounting (FIN, ACC) | Payments from Tri-Pay, offline payments with a second officer, ledger, aged receivables, collections with follow-up log, reminders and escalation, commissions payout, requisitions with quotes and limits, invoices with sequential numbers, VAT and receipts, departmental budgets against actual, vendors, bills and scheduled payments, bank accounts with statement import and reconciliation, manual journals, period close with checklist and reopen requests, trial balance, P&L, balance sheet, cash flow and group consolidation, VAT and WHT with remittances, payroll journal, fixed assets with depreciation and assignment |
| Tasks, projects and operations (OPS) | Projects, tasks, views incl. Gantt with critical path, recurring tasks, escalation, time tracking and timesheets, workload, issues, reports, Zoho import, development projects per estate with contractors, costs and site photos, facility requests, asset register |
| Realtor network (RLT) | Form A (with home address), pipeline, onboarding checklist, events, induction through Tri-Pay, follow-up, bulk messages, source corrections with approval, recruitment and consultant reports |
| HR and administration (HR) | Employee records with protected data, document vault, leave, org chart, onboarding and offboarding, attendance with corrections, biometric log import, announcements, payroll export, exit access control (slips, cards, clearances, exceptions, compliance report), training history on the profile |
| Customer experience (CX) | Tickets, SLA clocks with escalation, CSAT, NPS, milestone messages, reports |
| Performance (PRF) | KPI library tied to live data, scorecards, targets, alerts, appraisal cycles with self-review, manager review and calibration |
| Departmental reporting (RPT) | Report templates, workflow with deadlines and escalation, register, figures pre-filled with extra rows, executive weekly digest |
| Learning and development (LND) | Programmes, sessions with RSVP and attendance, assignments, timed assessments, paper exam scores, import of past results, continuous assessment, reading list assigned to people, certificates, reminders |
| Team chat (CHAT) | Channels, direct and group messages, threads, reactions, pins, mentions, files, search, presence, do-not-disturb, sharing tasks, tickets, leads, clients and sales, message to task, administration, Slack history import, calls through a one-click Google Meet link (created through the Google Calendar API when configured) |
| Dashboards (DSH) | Executive, sales, department and personal dashboards with drill-down, filters and exports, scheduled reports by email |
| Files, email and SMS | Private file uploads served only to people who may open the record; email by SMTP or SendGrid; SMS by Termii, Africa's Talking or Twilio; delivery queue, retries and suppression. WhatsApp Business (Meta Cloud API or Twilio) with approved templates, inbound replies logged on the client or realtor, opt-outs, bulk messages to realtors and a notification channel. Google Drive links on clients, plots, sales, tickets, projects and employee documents. Not verified against live providers. See `docs/files-email-sms.md` and `docs/channels.md` |

The web interface in [`frontend/`](frontend/README.md) covers all of the above and is served at `/app`.

## Preview deployment

The preview runs this code with the embedded demo database, so **its data is synthetic and resets when the server restarts**. To keep data permanently, set `DATABASE_URL` to a managed PostgreSQL database; migrations run automatically on start.

Ways to host it (all read the repo's `master` branch):

- **Render:** *New → Blueprint*, pick this repo; `render.yaml` sets everything up. The URL it gives you shows the preview page and `/docs`.
- **Any container host** (Fly.io, Railway, Azure/AWS container services): build the `Dockerfile`, set `DEMO_MODE=true`, `MFA_ENFORCE=false`, `JWT_SECRET`.
- **Vercel:** `vercel.json` and `api/index.js` are included. Note that serverless instances each hold their own demo database, so a container host is the better choice for a shared preview.
