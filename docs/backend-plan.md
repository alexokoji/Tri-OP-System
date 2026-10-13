# Tri-OP backend build plan

Sources: **Developer Brief & Scope of Work** (TRC-OPS-SPEC-001 v0.3, "the Brief") and **PRD – Unified Enterprise Platform** v1.0 ("the PRD").
Status: draft for review. Nothing is built yet; the repo is empty.

---

## 1. How the two documents fit together

| Document | Used for | Authority |
|---|---|---|
| Brief | Business rules, state machines, integrations, phasing (P1/P2/P3), acceptance | **Wins on any conflict** |
| PRD | Product shape: RBAC model, dashboards, widget library, notification model, NFRs, stack options | Fills gaps the Brief leaves open |

### Conflicts and how this plan resolves them

| # | Topic | Brief | PRD | Decision in this plan |
|---|---|---|---|---|
| 1 | Payments | Client payments live in **Tri-Pay** (separate product); Tri-OP posts them to the ledger | Moniepoint API does disbursement | Build a `PaymentProvider` port. **Tri-Pay adapter is P1.** Moniepoint adapter (outbound disbursement of approved expense requisitions) is P2 and needs an owner to confirm it is still wanted. |
| 2 | Payroll | Tri-OP **does not run payroll**; exports inputs, posts the journal | HR module does "salary processing and payslips" | Follow Brief: payroll export (HR-07) and payroll journal (ACC-07), both P2. No payslips. |
| 3 | Lead stages | New → Contacted → Inspection → Negotiation → Reserved → Won/Lost, configurable | 7 different stages | Pipeline stages are **data**, seeded with the Brief's defaults. |
| 4 | Property model | Estate → Phase/Block → Plot/Unit; lifecycle Available→Reserved→Allocated→Fully Paid→Documented (+Withheld, Revoked) | Generic property types and statuses | Brief's hierarchy and lifecycle. Residential/commercial/rental types are only a `property_type` attribute on units (not a priority). |
| 5 | Modules only in PRD | – | Procurement, live chat, knowledge base, AI features | **Not in scope for contract.** Procurement, KB and AI go in a post-handover backlog behind feature flags. Brief's Team Chat and Customer Experience cover chat and tickets. |
| 6 | Modules only in Brief | Realtor recruitment (TARP), L&D, Performance, Departmental reporting, Team chat, Tasks | – | In scope. The PRD has no spec for them, so the Brief is the only source. |
| 7 | Search | "mainstream technologies another team could take over" | Elasticsearch | Start with **Postgres full-text + trigram**. 300 users and about 400 clients do not justify a cluster. `SearchIndex` is an interface, so Elasticsearch/OpenSearch can be swapped in later. |
| 8 | Reporting data | Dashboard freshness ≤15 min | "Live data, no separate reporting DB" | Compatible: query the primary DB, use SQL views and a Redis cache with event-based invalidation. Add a read replica if load requires. |
| 9 | Backend framework | Vendor proposes | ASP.NET Core **or** NestJS | **NestJS (TypeScript)**, to share types and validation with the Next.js frontend. This is a recommendation; confirm with whoever owns the Triconna takeover. |
| 10 | Orchestration | Managed cloud, Triconna-owned accounts, 3 environments | Docker + Kubernetes | Docker images on a **managed container service** (ECS/Fargate or Azure Container Apps). Kubernetes is too much for 300 users and a small takeover team. |
| 11 | Module count | "Fourteen modules" (§5) vs "twelve modules" (§11) | – | Brief is inconsistent. This plan counts 14 (5.1–5.13, with 5.3 split into FIN and ACC). |
| 12 | Who enforces the second-officer rule | FIN-02 puts the confirm screen in Tri-Pay | – | Must be fixed in the Tri-Pay integration contract (Gate 1). See open question 1. |

---

## 2. Architecture

**Shape:** one deployable **modular monolith** (NestJS) with strict module boundaries, plus worker processes from the same codebase. It meets "another team could take over", 4-month delivery and 300 users. Modules talk only through public service interfaces and domain events, so any module can be split out later.

```
Next.js PWA ─┬─ REST /v1 (OpenAPI) ─┐
Tri-Pay      ─┤  (SSO + embedded)    │   ┌───────────── API process (NestJS) ─────────────┐
Ext. tools   ─┘  Open API / webhooks │   │ AuthN → Tenant ctx → RBAC+scope → Handler      │
Web forms ──── public intake ───────┘   │ Modules: inv crm fin acc rlt hr ops cx prf rpt │
                                         │          dsh chat lnd + platform services      │
WebSocket gateway (chat, presence) ──────┤                                                │
                                         └──────┬──────────────────────┬──────────────────┘
                                   PostgreSQL (RLS, system of record)   Redis (cache, BullMQ, pub/sub)
                                   Object storage (S3/Azure Blob)       Worker process (jobs, outbox relay, schedulers)
```

| Concern | Choice |
|---|---|
| Language/runtime | TypeScript, Node LTS, NestJS |
| DB | PostgreSQL 16, Row-Level Security for tenancy, `pg_trgm` + `tsvector` search |
| ORM/migrations | Drizzle or Prisma plus hand-written SQL for RLS, triggers and views. Pick one in Sprint 0 and keep migrations forward-only. |
| Jobs/queues | BullMQ on Redis: schedulers, retries, dead-letter queue |
| Realtime | WebSocket gateway with Redis adapter (chat, presence, live notifications) |
| Files | S3-compatible object storage, pre-signed upload/download, virus scan hook, versioning |
| PDFs | Server-side HTML→PDF (headless Chromium) from branded templates, QR verification |
| Auth | Argon2id passwords, short-lived JWT + rotating refresh tokens, TOTP 2FA, device/session table |
| API | REST `/v1`, OpenAPI generated from code, cursor pagination, idempotency keys on all unsafe money endpoints |
| Observability | OpenTelemetry, structured logs with request/tenant/user IDs, Sentry, health endpoints |
| IaC / CI | Terraform, GitHub Actions, Docker; dev → staging → prod in Triconna-owned accounts |

### Non-negotiable engineering rules

1. **Money** is `bigint` kobo plus a `currency` column. No floats anywhere. Naira is the company base currency, and the schema carries currency and an `fx_rates` table from day one (FIN-11).
2. **Every business row has `company_id`** and RLS policies on it. The tenant is set per request (`SET LOCAL app.company_id`) and a missing tenant fails closed (PLT-08).
3. **Authorization is enforced in the API layer**, never in the UI. Default-deny (PRD §8, §22).
4. **Permissions are data.** Roles, permissions, approval chains, pipeline stages, notification rules, numbering, templates and lookup lists live in tables and are editable from the admin console without code changes.
5. **The ledger is append-only and double-entry.** Corrections are reversing entries. Closed periods are locked by a DB-level check, not just app code.
6. **Everything is idempotent at the edges.** Webhooks and money endpoints dedupe on idempotency keys. Cross-system side effects use the **transactional outbox** (written in the same DB transaction, relayed by a worker with retries).
7. **State changes go through one service per aggregate** (plot status, payment status, lead stage, approval) that writes the history/audit row in the same transaction.
8. **Times** are stored as `timestamptz` (UTC); business rules evaluate in `Africa/Lagos`. Financial year is 1 July–30 June, per-company configurable.
9. **Audit log** is append-only: the app role has `INSERT` only, rows are hash-chained, nightly export to write-once storage. Financial records kept 7 years.

---

## 3. Platform services (build first, all P1)

These are shared by every module and gate all other work. They map to PLT-01…08, CHAT infrastructure, and the PRD's RBAC and security sections.

| Service | What it does | Key tables |
|---|---|---|
| **Tenancy & org** (PLT-08) | Company, department, team, branch/location, org chart from reporting lines, per-company settings | `companies`, `departments`, `teams`, `company_settings`, `locations` |
| **Identity** | Users, employees link, login, 2FA (mandatory for Executive/Finance/HR/Admin), sessions/devices, login history, time-limited auditor access | `users`, `credentials`, `mfa_factors`, `sessions`, `login_events` |
| **RBAC engine** (PRD §8) | Roles → permissions per module+action (view, create, edit, delete, approve, export, print, assign, manage-users); multi-role union; **data scopes**: own / team / department / branch / company / group; field-level restriction for salary, ID, disciplinary data | `roles`, `role_permissions`, `user_roles`, `scope_rules`, `field_policies` |
| **Policy guard** | One decorator `@Can(module, action)` plus a query-scope helper that injects the scope predicate into every repository query so lists, search, exports and dashboards cannot leak | – |
| **Maker-checker** | Generic rule "who created/raised cannot approve" (access rules; PRD §16.4) | `maker_checker_rules` |
| **Approvals engine** (PLT-01) | Chains per document type and amount threshold; sequential or parallel steps; delegation when approver is on leave (reads HR leave); comments, timestamps, return-for-correction, SLA reminders; emits `approval.decided` | `approval_chains`, `approval_steps`, `approval_requests`, `approval_actions`, `delegations` |
| **Audit** (PLT-07) | Interceptor plus explicit `audit.record()` for logins, approvals, exports, permission changes, document access, record edits (before/after JSON) | `audit_log` |
| **Notifications** (PLT-02) | Event → rule → recipient resolution → channel (in-app, email, SMS, push; WhatsApp P3) → template → delivery log with retry; per-user preferences; critical alerts cannot be switched off | `notification_rules`, `notification_templates`, `notifications`, `deliveries`, `user_prefs` |
| **Documents & templates** (PLT-03, INV-07) | Versioned files linked to ≥1 record; branded template engine (offer letter, allocation letter, acknowledgement, certificate, statement); QR verify endpoint; expiry alerts; access logging | `documents`, `document_versions`, `document_links`, `doc_templates`, `issued_documents` |
| **Numbering** | Gapless sequential numbers per company/type/FY (invoices, receipts refs, POs) using a locked counter row | `numbering_sequences` |
| **Search** (PLT-04, CHAT-05) | Global search over clients, plots, staff, invoices, tickets, messages, files; results filtered by the caller's scope | `search_documents` (+ GIN indexes) |
| **Data admin** (PLT-06) | Bulk import/export with validation and dry-run, integrity checks, recycle bin (soft-delete), record merge with re-pointing of FKs | `import_jobs`, `import_rows`, `merge_log` |
| **Export service** | PDF/Excel/CSV for every list and report, permission-checked and audited | – |
| **Admin console API** (PLT-05) | CRUD for users, roles, departments, companies, sequences, templates, lookups, approval chains, notification rules | `lookups` |
| **Events & jobs** | Domain event bus, outbox, cron registry (reservation expiry, SLA timers, escalation, reminders, scheduled reports) | `outbox`, `scheduled_jobs` |
| **Open API** (§8.2) | Documented `/v1`, API keys / OAuth client-credentials, outbound webhooks, rate limits | `api_clients`, `webhook_subscriptions` |

---

## 4. Domain modules

Phase tags come from the Brief. Each module lists the entities, the rules that are easy to get wrong, and the events it emits and consumes.

### 4.1 Property inventory & allocation (M-INV)
- **Entities:** `estates`, `phases_blocks`, `plots` (number, survey no., sqm, title type, price), `plot_status_history`, `reservations`, `allocations`, `title_documents` (survey, deed of assignment, C of O / Governor's Consent: status + expected date), `site_inspections`, `estate_layouts` (grid; map is P3).
- **Rules:**
  - State machine Available → Reserved (timed hold) → Allocated → Fully Paid → Documented, with Withheld and Revoked as side states. Every transition is logged with actor and reason.
  - **No double allocation (INV-04):** a partial unique index `UNIQUE (plot_id) WHERE status IN (active sale states)`, plus `SELECT … FOR UPDATE` on the plot in the reserve/allocate service.
  - Reservation expiry runs by scheduler and releases the hold unless `deposit.confirmed` arrived (INV-03).
  - Prices and payment-plan templates are **owned by Tri-Pay and synced in**. Tri-OP stores a read-only snapshot per estate. A sale snapshots its price and plan, so old sales keep their original price (INV-05).
- **Events out:** `plot.reserved`, `plot.released`, `plot.allocated`, `plot.fully_paid`, `plot.documented`. **In:** `payment.confirmed` (→ Fully Paid when the plan completes), `deposit.confirmed`, `plan.synced`.
- **Phase:** P1 INV-01–07; P2 INV-08 (titles), INV-09 (inspection booking); P3 map layout.

### 4.2 Sales & CRM (M-CRM)
- **Entities:** `leads`, `lead_sources` (incl. campaign), `lead_stage_history`, `pipeline_stages` (configurable), `clients` (360 view), `kyc_documents`, `interactions` (call/visit/email/WhatsApp), `assignment_rules`, `sales_targets`, `followups`, `sales` (links client + plot + plan + realtor).
- **Rules:**
  - Duplicate detection on normalized phone (E.164, strip the `p:` prefix) and lowercase email at capture and CSV import. Duplicates surface as a merge candidate and are never silently dropped.
  - Losing a lead requires a reason code.
  - Assignment rules: round-robin, by estate, by realtor, with auto-reassign if untouched for N hours.
  - **Convert won lead → sale in one transaction** (CRM-07): create client if needed, reserve/allocate plot, snapshot plan, attach realtor, then push the sale to Tri-Pay via outbox.
  - Realtor-submitted leads (from Tri-Pay) carry `realtor_id` and a **protection window** that blocks conflicting claims (RLT-09).
  - Daily call list and reminders are generated by a scheduler.
- **Public intake:** a signed/CAPTCHA-protected web-form endpoint and a CSV import pipeline.
- **Phase:** P1 all of CRM-01…09, except WhatsApp API in CRM-05, which is P3.

### 4.3 Finance & accounting (M-FIN, M-ACC): highest-risk module
- **Entities:**
  - Accounting: `chart_of_accounts`, `journals`, `journal_lines`, `accounting_periods`, `posting_rules`, `manual_journals` (approval), `fx_rates`.
  - Payables and receivables: `vendors`, `bills`, `scheduled_payments`, `invoices`, `invoice_lines`, `aged_receivables` (view).
  - Banking: `bank_accounts`, `bank_statements`, `bank_lines`, `reconciliations`.
  - Client payments: `client_payments` (mirror of Tri-Pay state: pending, confirmed, rejected), `offline_payments`.
  - Commissions and requisitions: `commission_schedules`, `commission_payouts`, `expense_requisitions`, `budgets`, `budget_lines`, `refunds`.
- **Rules:**
  - **Posting rules are data:** event (payment confirmed, commission approved, refund, expense) → debit/credit accounts. FIN-04 requires no re-keying, so postings are triggered by domain events inside the same transaction as the source change.
  - **Nothing counts as paid until Finance confirms** (Brief §7). Ledger posting happens on `payment.confirmed`, never on proof upload.
  - FIN-03 (cash/bank lodgement outside Tri-Pay): recorded in Tri-OP, **second-officer approval** via the approvals engine, then pushed to Tri-Pay so the client's plan stays accurate.
  - Period close (ACC-05): month-end checklist → lock. A DB trigger rejects postings into locked periods. Reopening requires an Executive and is logged.
  - Collections (FIN-06): aged receivables 0–30/31–60/61–90/90+; overdue installments auto-create follow-up tasks and escalate (assignee → HOD → default review).
  - Commission approval (FIN-07): schedule received from Tri-Pay → **Operations Director approves** on the embedded screen → posts to ledger → payable. Maker-checker enforced.
  - Expense requisitions (FIN-08): chain by role and amount from the approvals engine.
  - Reconciliation: CSV/Excel statement import, suggested matches by amount/date/reference, confidence-ranked.
  - Statements: trial balance, P&L, balance sheet, cash flow per company (group consolidation is P3).
- **Phase:** P1 FIN-01–08, 10, 11 and ACC-01–05. P2 FIN-09 (budgets), ACC-06 (VAT/WHT), ACC-07 (payroll journal). P3 ACC-08 (fixed assets) and consolidation.

### 4.4 Realtor recruitment & network (M-RLT)
- **Entities:** `realtors` (pre-induction), `realtor_stage_history`, `recruitment_sources`, `consultant_campaigns` (own Form A link, platform, dates, budget), `onboarding_checklists`, `checklist_items`, `realtor_events` (calendar, invites, attendance), `realtor_followups`, `consultant_statements`.
- **Pipeline:** Entry registered → Onboarding in progress → Ready for induction → Inducted (Associate) → Maverick; Inactive and Exited are side states.
- **Source rules (RLT-01), enforce in code and DB:**
  - Source precedence: valid referral code > Consultant campaign link > Triconna brand (ads, walk-in, organic).
  - **The link or code decides. The "How did you hear?" answer is stored for marketing only.**
  - Source is **immutable once saved**, enforced by a DB trigger. A correction goes through Operations Director approval + logged reason + notification to the Consultant.
  - Duplicates matched by phone.
- **Induction (RLT-05):** TARP Admin approves Form C → outbox call to Tri-Pay to create the Associate account and referral code. Tri-Pay's response (`associate.created`) is stored. Levels, network, commissions after that live in Tri-Pay and are shown via embedded screens.
- **Reports:** recruits by source/campaign, conversion Entry→Associate, time per stage, attendance, active vs inactive, cost per recruit per ad campaign, quarterly Consultant report; P2 monthly Consultant statement and bulk SMS/email/WhatsApp (RLT-07).
- **Phase:** P1 except RLT-07 and RLT-11 (P2).

### 4.5 HR & administration (M-HR)
- **Entities:** `employees`, `employment_history`, `employee_documents` (vault, expiry), `leave_types`, `leave_balances`, `leave_requests`, `holidays`, `attendance_entries`, `attendance_corrections`, `onboarding_templates`, `offboarding_templates`, `announcements` + `acknowledgements`, `payroll_inputs`, `exit_slips`, `exit_log`, `exit_exceptions`.
- **Rules:**
  - **Attendance (HR-06):** clock in/out with `work_mode` (office, remote, field). Office mode is verified by geofence or office-network CIDR allow-list. Lateness is computed against the configurable 8:30 resumption time. Missing clock-out is flagged by an end-of-day job. Corrections go through line-manager approval. Biometric import via adapter (P2).
  - Leave approvals use the approvals engine with delegation. Approved leave updates balances, the team calendar and approval delegation.
  - Salary, ID and disciplinary data are **field-policy protected**: visible to HR and Executives only, and encrypted at application level.
  - Onboarding/offboarding generates tasks for HR, IT, Finance and the line manager through the Tasks module.
- **Phase:** P1 HR-01–06, 10. P2 HR-07 (payroll export). P3 HR-08 (exit control), HR-09 (training history on profile).

### 4.6 Tasks, productivity & operations (M-OPS)
- **Entities:** `projects`, `milestones`, `tasks`, `subtasks`, `checklists`, `task_dependencies`, `task_comments` (@mentions), `task_followers`, `task_activity`, `recurring_rules`, `saved_views`, `time_entries`, `timesheets`, `issues`, `project_templates`, `record_links` (task ↔ any Tri-OP record).
- **Rules:**
  - A task can be created from any record (client, plot, ticket, report) and stays linked via a polymorphic `record_links` table.
  - Dependencies are a DAG, so cycle checks run on write. The Gantt endpoint returns the critical-path data.
  - Recurrence is stored as RRULE; the scheduler materializes the next instance.
  - Reminders before due date. **Escalation:** overdue → assignee → line manager → HOD on timers.
  - My Work aggregates today/overdue/followed tasks plus pending approvals across all modules (queries the approvals engine).
  - Zoho Projects import (OPS-12): projects, tasks, assignees, due dates, comments mapped from export files.
- **Phase:** P1 OPS-01–06, 09, 11, 12. P2 OPS-07 (time), 08 (workload), 10 (issues). P3 OPS-13 (estate development projects), 14 (assets), 15 (facility requests).

### 4.7 Customer experience (M-CX)
- **Entities:** `tickets`, `ticket_messages`, `ticket_categories`, `sla_policies`, `sla_timers`, `csat_responses`, `nps_responses`, `milestone_notifications`.
- **Rules:** tickets arrive by email (inbound mailbox poller/webhook), phone/walk-in (manual) and Tri-Pay (API). Each links to a client and a plot. SLA timers are by priority and use business hours. A breach triggers escalation. CSAT is sent on close; NPS and client milestone notifications (allocation, full payment, document ready) are P2.
- **Phase:** P1 CX-01–03. P2 CX-04, 05.

### 4.8 Performance management (M-PRF)
- `kpi_definitions` (per role, with a `metric_provider` key), `kpi_targets` (per period), `kpi_actuals` (computed), `scorecards`, `alerts`. Providers are small functions each module registers (task on-time rate, sales vs target, follow-up compliance, attendance, training). Traffic-light thresholds are data. Underperformance alerts go to the line manager. Appraisal cycles are P3.

### 4.9 Departmental reporting (M-RPT)
- `report_templates` (a JSON-schema form builder mirroring the existing weekly/monthly/annual templates: follow-up section, figures table, declaration), `report_submissions`, `submission_reviews`. Workflow: submit → review → accept/return, with deadline tracking. It replaces the TR-OPS-REG-001 register. Figure pre-fill from system data is P2; the executive digest is P3.

### 4.10 Dashboards (M-DSH)
- A **widget registry**: each widget is a server-side function `(scopeContext, filters) → data` that applies the same RBAC scope predicate as the module lists. Layouts per role and per user are data. Redis caches with event-based invalidation and a TTL of ≤5 min, which meets the 15-min freshness target. Every figure returns a drill-down query descriptor, so a click opens the records behind it (DSH-01). Scheduled report emails (e.g. daily collections summary to MD and COO at 18:00) are P2.

### 4.11 Team chat (M-CHAT)
- **Entities:** `channels` (public/private/dm/group, auto-created per department from the org chart), `channel_members`, `messages` (threads, edits, reactions, mentions), `attachments`, `read_state`, `presence`, `retention_policies`, `shared_links` (record ↔ message).
- **Rules:** WebSocket delivery over Redis pub/sub; presence follows clock-in; the Announcements channel is post-restricted to management; search honours channel membership; **no external guests**; admins can export, set retention and revoke access when staff leave (hooked to HR offboarding). "Message → task" calls the Tasks service. Slack history import is P2; calls (Google Meet link) are P3.
- Design messages to be partitionable by month from the start.

### 4.12 Learning & development (M-LND)
- **Entities:** `programmes` (quarterly theme), `sessions`, `session_attendance`, `materials`, `assignments`, `submissions`, `assessments`, `question_banks`, `questions`, `attempts` (server-timed, randomised draw), `scores`, `continuous_assessment_weights`, `reading_list`, `certificates`.
- **Rules:** shares the calendar with Realtor events (RLT-04) through a common `calendar_events` and invitations service. Auto-marking for multiple-choice; short-answer goes to manual grading. Continuous assessment is a weighted score per person per quarter. Feeds KPIs and the staff profile.
- **Phase:** P1 LND-01, 02, 03, 06. P2 LND-04, 05, 07, 08, 10. P3 LND-09 (certificates).

### 4.13 Shared: calendar & invitations
Used by site inspections, realtor events, training sessions, leave, tasks and meetings: `calendar_events`, `attendees`, `invitations`, `reminders`. Building it once in the platform layer avoids four copies.

---

## 5. Integrations

| System | Direction | Phase | Approach |
|---|---|---|---|
| **Tri-Pay** | Both ways | **P1, critical path** | Anti-corruption layer module `integrations/tripay` (see below) |
| Email (SMTP/provider) | Out + in (tickets) | P1 | Provider-agnostic mail port; delivery log; bounce handling |
| Nigerian SMS gateway | Out | P1 | `SmsGateway` port, provider adapter chosen by Triconna, sender-ID config |
| Website lead forms | In | P1 | Public intake API with CAPTCHA, signed form tokens, per-form source/campaign tag |
| Google Drive | In/out | P2 | Migration archive links and optional doc sync |
| Biometric device | In | P2 | File/API import adapter, only if a device is adopted |
| WhatsApp Business | Both | P3 | Behind the notification channel port and CRM interaction log |
| Moniepoint | Out | P2, needs confirmation | `PaymentProvider.disburse()` for approved requisitions |
| Firebase (push) | Out | P1 (PWA push) | Optional; web-push is enough for the PWA |

### Tri-Pay integration design
Tri-Pay is built by another developer in 60 days, is specified in a separate brief (TRC-OPS-SPEC-002), and **its API contract is not in the documents provided**. Treat it as the main schedule risk.

- **Contract-first:** write the OpenAPI + webhook schemas with the Tri-Pay developer in weeks 1–2 (Gate 1). Triconna arbitrates disputes.
- **Mock first:** build a local Tri-Pay stub and contract tests (Pact or Schemathesis) so Tri-OP is not blocked before the sandbox arrives on day 30.
- **Inbound webhooks** (Tri-Pay → Tri-OP): HMAC-signed with timestamp and replay window; stored raw in `inbound_events` with a unique `event_id` (idempotent); processed async; failures retry with backoff then go to a dead-letter view in the admin console.
  - Events: `payment.pending`, `payment.confirmed`, `payment.rejected`, `deposit.confirmed`, `plan.synced`, `commission.calculated`, `associate.created`, `ticket.created`, `realtor.lead_submitted`.
- **Outbound** (Tri-OP → Tri-Pay): all via the outbox with idempotency keys. `sale.created`, `offline_payment.recorded`, `realtor.inducted`, `plan.restructured`, `plot.transferred`/`revoked`.
- **Daily reconciliation job** compares Tri-Pay's report against Tri-Pay-derived ledger entries and raises a discrepancy task for Finance.
- **SSO:** Tri-OP acts as an OIDC identity provider, or issues short-lived signed tokens, so staff open embedded Tri-Pay admin screens without a second login. Embedded screens load in an iframe with a strict `frame-ancestors` CSP, and the role passed in the token is mapped to Tri-Pay's permissions.
- **Embedded screens need backend support:** a token-minting endpoint per screen (payment confirmation, commission approval, realtor network) that carries the user's role and company.

---

## 6. Lead-to-ownership flow, step by step (the core flow)

1. `POST /leads` (form, CSV, manual or realtor-submitted via Tri-Pay) → dedupe → assign by rule → follow-up scheduled.
2. Inspection booked (calendar event, assigned officer) → lead stage advances. Outcome recorded.
3. `POST /plots/{id}/reserve` → lock plot, create timed reservation, schedule expiry job.
4. Pick estate, plot size and Tri-Pay plan template → `POST /sales/convert`: one transaction creates client, allocation, price/plan snapshot, realtor link and an outbox `sale.created`.
5. Tri-Pay publishes the plan; the client pays and uploads proof there. Tri-Pay sends `payment.pending` → shown in Tri-OP.
6. Finance confirms on the embedded screen (above-threshold payments need a second officer) → Tri-Pay sends `payment.confirmed`.
7. Tri-OP, in one transaction: stores the payment, **posts the journal** (cash/bank Dr, client receivable/deferred income Cr), updates the plan balance, advances the plot status, emits `payment.confirmed` for dashboards and notifications. The receipt is issued by Tri-Pay (target: under 5 min end to end).
8. Plot reaches Fully Paid → CX milestone notice → title-document tracking → Documented.
9. Overdue installments run the collections chain (reminder by Tri-Pay, follow-up task by Tri-OP, HOD alert, default review).
10. Commission schedule from Tri-Pay → Operations Director approves → ledger posting → payable.

---

## 7. Data migration plan (backend side)

| Source | Target | Backend work |
|---|---|---|
| Land Allocation DB (Google Sheets, one tab per estate) | Estates, plots, statuses, owners, titles | Import template (due week 3), splitter for "20 & 25" multi-plot cells, text→number/date conversion, estate-level validation |
| TR Client Payment Tracker (Excel, about 400 records) | Clients, realtor and lead-source attribution, doc status; plans and balances → Tri-Pay | Merge duplicates by phone; one **opening payment** per plan for amount paid to date; cross-check every Sold plot has a client and price, and vice versa |
| TARP Community General Sheet | Realtor pipeline and Tri-Pay realtor register | Strip `p:` from phones, dedupe across tabs, confirm source, map tabs → stages |
| Zoho Projects | Projects/tasks | Mapper (OPS-12) |
| Slack | Chat (P2) | Slack export importer for chosen channels |
| CAVE/CIDA | L&D (P2) | CSV import |

Tooling: staged import tables, **dry-run mode that produces the reconciliation report** (plot counts by estate and status; contract value, paid and balance per estate), rollback by import batch ID, and an idempotent re-run for the final delta at cut-over. A **parallel run** compares old and new for one billing cycle.

---

## 8. Security, compliance and operations

- **NDPA 2023:** data inventory, lawful-basis and consent fields on leads and clients, data-subject export and erasure with finance-retention exceptions, breach log, access logging for PII documents.
- **Encryption:** TLS everywhere; DB and bucket encryption at rest; application-level encryption (KMS-managed keys) for salary, ID numbers and disciplinary text.
- **Backups:** PITR plus hourly snapshots and daily backups, 30-day retention, **quarterly restore drill**. Targets RPO ≤ 1 h, RTO ≤ 4 h (the PRD asks for under 24 h and under 4 h; the Brief's hourly backups allow tighter).
- **Performance:** pages under 2 s on 4G, API p95 under 500 ms for reads, standard reports under 5 s for 12 months, 300 concurrent users. Add k6 load tests to CI nightly.
- **Availability:** 99.5% in 07:00–20:00 WAT. Run at least two API instances, a managed Postgres with a standby, and health checks.
- **Pen test** before go-live of each phase; no open critical or high findings at acceptance.
- **Secrets:** cloud secret manager, no secrets in the repo; secret scanning in CI.

---

## 9. Delivery plan

The Brief gives 4 months, with a beta at month 2 containing **every P1 requirement** and full handover at month 4. P1 is most of the work, so the first 8 weeks are very tight. Run parallel squads.

### Backend squads (suggested; vendor to confirm sizes)

| Squad | Scope |
|---|---|
| A. Platform | Tenancy, identity, RBAC, audit, approvals, notifications, documents/templates, numbering, search, admin console, jobs/outbox, Open API, CI/CD, IaC |
| B. Finance & Tri-Pay | Ledger, AR/AP, banking, reconciliation, commissions, collections, **Tri-Pay adapter** |
| C. Sales & Realtors | Inventory, CRM, realtor pipeline, intake forms, migration tooling for estates/clients/realtors |
| D. People | HR, attendance, leave, L&D, calendar service |
| E. Work & Insight | Tasks/projects, chat, CX, performance, reporting, dashboards, Zoho/Slack import |

Roughly 2–3 engineers per squad plus a tech lead, 1–2 QA, 1 DevOps. Squad E depends on A and B for dashboards and KPIs, so staff it to start on tasks and chat first.

### Timeline

| Sprint | Weeks | Backend goals | Gate |
|---|---|---|---|
| **S0 Foundation** | 1–2 | Repo, CI/CD, three environments, ADRs, DB baseline and RLS harness, auth + 2FA, RBAC skeleton, audit, outbox, **Tri-Pay contract signed**, import templates drafted | **Gate 1:** designs signed off + Tri-Pay contract |
| **S1** | 3–4 | Approvals, notifications, documents/templates, numbering, search; inventory + plot state machine; leads + dedupe + pipeline; ledger core + chart of accounts; employees + leave; tasks core; Tri-Pay mock | Demo |
| **S2** | 5–6 | Sale conversion, Tri-Pay webhooks (against sandbox from day 30), payment posting, offline payments, aged receivables; realtor pipeline + Form A; attendance; task views/escalation; chat core; tickets + SLA; migration dry run | Demo |
| **S3** | 7–8 | Commissions, requisitions, bank reconciliation, period close, dashboards, scorecards, department reports, announcements; hardening, perf test, UAT fixes, data migration + sign-off, pen test prep | **Beta live (month 2)**, parallel run starts |
| S4–S5 | 9–12 | P2 items: budgets, tax, payroll export/journal, time tracking, workload, issues, assessments, CSAT/NPS, bulk comms, scheduled reports, titles, inspections, Slack/CAVE import, Drive, biometric | – |
| S6 | 13–14 | P3 items: exit control, appraisals, fixed assets, consolidation, estate dev projects, assets, facility, layout map, certificates, WhatsApp, calls, executive digest. **First to move if time runs short, only by written agreement.** | – |
| S7 | 15–16 | Pen test remediation, restore drill, docs (role guides, admin guide, technical manual, API docs, runbook), training, access and credentials handover | **Full handover (month 4)**, 30-day hypercare |

### Definition of done for every requirement
Linked to its requirement ID (e.g. `FIN-03`) in tests and PR titles; permission tests for each role in the matrix; audit events verified; OpenAPI updated; migration and rollback tested; seed data for demos.

---

## 10. Testing strategy

- **Finance logic:** property-based tests that every journal balances; ledger invariants (sum of debits = credits, no posting into closed periods); idempotency replay tests; reversal tests. Contractually required ("automated tests on finance logic").
- **Authorization:** a generated matrix test per role × module × action × scope, run in CI. Include cross-tenant leakage tests against RLS.
- **State machines:** exhaustive transition tests for plots, leads, payments, approvals; **concurrency tests** for double allocation (parallel reserve calls) and reservation expiry races.
- **Tri-Pay:** contract tests, webhook replay/out-of-order/duplicate tests, failure injection with retries and dead-letter.
- **Migration:** reconciliation report equals source totals; re-run is idempotent.
- **E2E acceptance:** the Brief's required scenario: sale → plan → proof → confirmation → receipt → ledger → dashboard.
- **Non-functional:** k6 for 300 users; ZAP/Burp scans; restore drill.

---

## 11. Top risks

| Risk | Impact | Mitigation |
|---|---|---|
| Tri-Pay contract unsettled or sandbox late (day 30) | Beta slips; payments are the core flow | Contract-first, mock server, contract tests, one named integration owner per side |
| P1 volume vs. 8 weeks | Missed beta | Five parallel squads, platform services first, ruthless P1 scope, P3 defers only by written change request |
| Money-handling defects | Wrong receipts or ledger | Immutable ledger, idempotency, finance test suite, parallel run, daily reconciliation |
| RBAC/scope leak | Salary/PII exposure | Default-deny, central query scoping, RLS, matrix tests, pen test |
| Dirty legacy data | Wrong balances or ownership | Dry-run reports, Finance/Sales/Ops sign-off, Triconna clean-up starting now |
| Scope drift from the PRD (Procurement, AI, Moniepoint) | Budget and time | Explicit post-handover backlog; changes via written change request |
| Hosting/licence unknowns | Delays | Decide cloud provider and Helvetica Neue web licence before S0 |

---

## 12. Open questions (need an owner's answer before or during S0)

1. **Second-officer rule on Tri-Pay confirmation (FIN-02):** does Tri-Pay enforce the amount threshold, or does Tri-OP? Where is the threshold set?
2. **Tri-Pay API contract:** auth style, event list and payloads, SSO mechanism (OIDC vs signed token), how plan templates sync.
3. **Moniepoint:** is automatic disbursement in scope for P2, or are requisitions paid manually and recorded?
4. **Cloud:** Azure or AWS? (Both were left open.)
5. **Backend framework:** confirm NestJS against whoever takes over maintenance.
6. **Approval thresholds and chains** (PRD 28.2 #1) for requisitions, manual journals, commissions and plot transfers.
7. **Reservation hold period, protection window length, lead-untouched hours, SLA targets by priority:** the Brief leaves these as "set number"; they will be settings, but defaults are needed.
8. **Office network ranges / geofence coordinates** for attendance, and whether a biometric device is being adopted.
9. **Data retention:** audit logs and document versions (PRD 28.2 #3); chat retention default.
10. **Is the PRD's Procurement module, live chat, knowledge base and AI feature set wanted at all?** The Brief excludes them. Confirm so they do not creep in.
11. **Group-level roles:** the Brief has Group Executive and Company Executive, but the PRD has a single org. Confirm which companies exist at launch beyond Triconna Real Estate.
12. **SMS and email providers**, and sender IDs/domains.

---

## 13. Proposed repository layout

```
tri-op-system/
├─ apps/
│  ├─ api/                    # NestJS HTTP API + WebSocket gateway
│  ├─ worker/                 # BullMQ processors, schedulers, outbox relay
│  └─ web/                    # Next.js (separate workstream)
├─ packages/
│  ├─ domain/                 # shared types, enums, zod schemas
│  ├─ platform/               # tenancy, rbac, approvals, audit, notifications, documents, numbering, search
│  └─ modules/
│     ├─ inventory/ crm/ finance/ accounting/ realtors/ hr/
│     ├─ work/ cx/ performance/ reporting/ dashboards/ chat/ lnd/ calendar/
│     └─ integrations/ (tripay, sms, email, drive, biometric, whatsapp, moniepoint)
├─ db/
│  ├─ migrations/             # forward-only SQL (incl. RLS, triggers, views)
│  └─ seeds/                  # roles, chart of accounts, pipeline stages, templates
├─ tools/
│  ├─ migration/              # import templates and reconciliation reports
│  └─ tripay-mock/            # contract stub server
├─ infra/                     # Terraform, Dockerfiles, runbooks
└─ docs/                      # ADRs, this plan, API docs, role guides
```

---

## 14. Recommended next steps

1. Review this plan; work through the open questions in section 12, starting with 1–5.
2. Scaffold **Sprint 0**: monorepo, CI, Docker, Postgres + RLS test harness, auth + 2FA, RBAC skeleton, audit log, outbox, health/OpenAPI.
3. In parallel, draft the Tri-Pay OpenAPI/webhook contract and the Tri-Pay mock.
4. Write the data model (ERD + migrations) for platform, inventory, CRM and ledger first, since they are on the critical path to the beta.
