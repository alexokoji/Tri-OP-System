---
title: "Tri-OP Integration Guide"
subtitle: "What Tri-OP gives, what it collects, and how Triconna.com and Tri-Pay connect to it"
---

# 1. The picture

Three systems, one customer journey.

| System | What it owns | Talks to Tri-OP by |
|---|---|---|
| **Tri-OP** | The estates and plots (and their prices and status), every lead, client and inspection, sales, the accounting books, realtors (TARP) and everything internal | – |
| **Triconna.com** (the website) | What visitors see and fill in: properties, forms | The **Integration API** (it reads properties, and sends forms in) |
| **Tri-Pay** | Money: payments, receipts, payment plans, commissions, the payment page | The **Integration API**, signed **events** in both directions, and **webhooks** |

The rule that keeps them straight: **Tri-OP is the source of truth for properties and people. Tri-Pay is the source of truth for money.** The website shows what Tri-OP says and never stores its own copy of the properties. Nothing is typed twice.

```
 Triconna.com ──reads──▶  TRI-OP  ◀──reads / purchases──  Tri-Pay
   (website)   ◀─ webhooks ─  │  ─ webhooks / events ─▶  (payments)
        │ forms (inspection, client, realtor, enquiry)       ▲
        └────────────────────▶  TRI-OP  ◀── payment events ──┘
```

# 2. The customer journey, end to end

1. **Browse.** The website lists estates, plots, prices and plans. *It reads them from Tri-OP* (`GET /api/v1/estates`, `/plots`, `/estates/{id}/layout`).
2. **Enquire.** A visitor sends the contact form. *Tri-OP opens a support ticket and gives back a reference number* (`POST /api/v1/tickets`).
3. **Book an inspection** (physical or virtual) and choose the estate, and optionally the plots they like. *Tri-OP creates (or finds) the lead, books the inspection, and makes its own **inspection code**.* The code is sent to the person **by SMS and by email** (`POST /api/v1/inspections`).
4. **Fill the client form** (their details, next of kin, ID, passport photo, referral, signed terms). *Tri-OP creates the client record and attaches it to the inspection code* (`POST /api/v1/clients`, then `/photo` and `/identity-document`).
5. **Go for the inspection.** The Tri-OP officer records the outcome. From that moment the code shows **inspected**.
6. **Make payment.** The website's *Make payment* page asks for the **inspection code** and hands the visitor to **Tri-Pay**. Tri-Pay looks the code up in Tri-OP (`GET /api/v1/inspection-codes/{code}`) and gets the person's details, what they inspected and chose, their history, the estate's prices and plans, and whether they have inspected. It fills the page automatically.
7. **Choose plots and pay.** Tri-Pay shows the estate and plots; the visitor selects and pays through Tri-Pay's gateway.
8. **The purchase reaches Tri-OP.** Tri-Pay tells Tri-OP what was bought (`POST /api/v1/purchases`). Tri-OP creates **one sale for each plot** in the client's name, moves the plots to *allocated*, and posts the receivable.
9. **Payments follow.** Each payment Tri-Pay confirms comes to Tri-OP as a signed event (`payment.pending`, `payment.confirmed`) keyed by the **sale number**. Tri-OP updates the sale, the plot (to *fully paid* when settled) and the books.

A person who goes for two inspections gets **two codes**, one for each inspection.

# 3. The inspection code

* **Format:** `INS-XXXX-XXXX` (letters and digits that cannot be confused: no 0, O, 1, I or L). Not case-sensitive. Example: `INS-K7M2-Q9XA`.
* **One per inspection.** A new booking, even for the same person, makes a new code. Codes never repeat.
* **Sent** by SMS and email as soon as the inspection is booked. Staff can **Resend Code** from the Inspections tab.
* **What it opens** (`GET /api/v1/inspection-codes/{code}`):

| Part | Contents |
|---|---|
| `inspected`, `can_proceed_to_payment` | `true` once the officer has recorded the inspection as completed. This is the gate for payment. |
| `inspection` | status (`scheduled`, `completed`, `cancelled`), result (`interested`, `undecided`, `not_interested`), type (`physical` or `virtual`), date, time, officer, where it was booked from |
| `person` | A **client** (name, phone, email, address, title, gender, date of birth, marital status, nationality, state of origin, occupation, employer, alternate phone, ID type, ID number and NIN **masked**, next of kin) or, before the client form, a **lead** (name, phone, email, location) |
| `registration` | A checklist of what is still missing before they can buy: `client_registered`, `identification`, `next_of_kin`, `passport_photo`, `id_document`, `terms_signed` |
| `estate` | The inspected estate with its description, promotion, deposit, title, inspection days, pictures, **prices by size**, **payment plans**, plots available, instalments flag |
| `chosen_plots` | The plots the person chose, each with status, size, size class and price (so Tri-Pay can show them and see if they are still free) |
| `history` | Their other inspections (codes, estates, dates, outcomes) and their purchases (sale number, plot, price, paid, balance) |

* **Safety.** The code is a key to personal data, so it is only usable **server to server** with an API key that has the `inspections:read` permission. Full NIN and ID numbers are **never** returned (masked only). A key that tries 10 unknown codes in a minute is stopped for a minute.

# 4. What Tri-OP gives (read the properties and more)

All calls: `Authorization: Bearer triop_live_…` on `https://<your-tri-op-address>/api/v1`. Money is whole **kobo**. Lists take `page` and `page_size` (up to 200) and answer `{ data, page, has_more }`.

| Call | Permission | Returns |
|---|---|---|
| `GET /me` | any | Who the key is, its permissions, the company |
| `GET /estates` (`?status=`, `?visible=true`) | `inventory:read` | Every estate: code, name, location, status, **description, promotion, inspection days, title document, initial deposit**, **pictures**, plots total / available / reserved / sold, **prices by plot size**, **payment plans** (months, deposit %, uplift %), `instalments_available`, `price_from_kobo`, `plot_map_available` |
| `GET /estates/{id}` | `inventory:read` | One estate, same fields |
| `GET /estates/{id}/layout` | `inventory:read` | The survey-plan picture and each plot's marker (x, y as percent, status, size class) so the site can draw the **plot map** |
| `GET /plots` (`?estate_id=&status=&size_class=&min_price_kobo=&max_price_kobo=`) | `inventory:read` | Plots: number, block, size, **size class** (`mini`, `standard`, `premium`), price, **status**, title type, estate |
| `GET /plots/{id}` | `inventory:read` | One plot |
| `GET /files/{id}` | `inventory:read` | An estate picture or survey plan (only those) |
| `GET /inspection-codes/{code}` | `inspections:read` | Section 3 |
| `GET /inspections` (`?status=&estate_id=&client_id=&created_since=`) | `inspections:read` | Inspections with their codes |
| `GET /sales`, `GET /sales/{id}` | `sales:read` | Sales, balances, instalments, payments |
| `GET /clients`, `GET /clients/{id}` | `clients:read` | Clients (name, phone, email, address) |
| `GET /realtors` (`?level=associate\|maverick&stage=`) | `realtors:read` | Realtors with stage and referral code |

**Plot statuses:** `available`, `reserved`, `allocated`, `paid`, `documented`, `withheld`, `revoked`. A website should show `available` as selectable, `reserved` as held, and `allocated`, `paid` and `documented` as sold.

**Mini, standard and premium plots.** The standard plot size range is set in Tri-OP (Admin > Settings > Plot sizes). A plot below the range is `mini`, inside it `standard`, above it `premium`. The plots list also returns the range as `standard_plot_sqm`.

**Prices.** Each estate has a price list by plot size (synced from Tri-Pay) and payment plans. A plan's `uplift_pct` is the surcharge on the balance (for example the website's 10%), and `deposit_pct` the initial deposit. Tri-OP builds the instalment schedule from the plan when a sale is made.

# 5. What Tri-OP collects from Triconna.com

Each website form posts to one Tri-OP call. The website developer sends the answers; the table says where each lands. (The website pages are built from templates that load their text and options when opened, so the **exact field names and the option lists must be confirmed with the website developer**. The mapping below uses the labels seen on the pages.)

## 5.1 Enquiry form (Contact page) → `POST /api/v1/tickets`  (`tickets:write`)

| Website field | API field | Lands in Tri-OP |
|---|---|---|
| Topic | `category` | Customer Experience ticket category |
| Full name | `requester_name` | Ticket requester |
| Phone / WhatsApp | `requester_phone` | Ticket requester (matched to an existing client by phone) |
| Email (optional) | `requester_email` | Ticket requester |
| Message | `description` | First message on the ticket |
| (subject line) | `subject` | Ticket subject (use the topic and the person's name) |

Answer: `{ data: { id, ticket_no } }`. Show `ticket_no` as the **reference number** the page promises.
To make it a lead instead of a ticket, use `POST /api/v1/leads` (`leads:write`): `name`, `phone`, `email`, `location`, `ready_for_inspection`, `budget_kobo`, `property_interest`, `campaign`.

## 5.2 Inspection booking → `POST /api/v1/inspections`  (`inspections:write`)

| Field | Notes | Lands in Tri-OP |
|---|---|---|
| `name`, `phone`, `email` | name and phone required | A **lead** in Sales & CRM (source *website*, assigned by the round-robin rule). If the phone already belongs to a client or open lead, that record is used, not duplicated |
| `location` | where the person lives | Lead location |
| `estate_id` or `estate_code` | required | The inspection's estate; the lead's property interest |
| `plot_ids` | plots they like (optional) | Kept on the inspection; returned as `chosen_plots` |
| `preferred_date` (YYYY-MM-DD), `preferred_time` (HH:MM) | date required; time defaults to 10:00 | The inspection's date and time |
| `mode` | `physical` or `virtual` | Inspection type |
| `notes` | optional | Inspection notes |

Answer: `{ data: { inspection_id, inspection_code, estate, scheduled_date, scheduled_time, mode, code_sent } }`. The code is **already on its way** by SMS and email; the page can also show it. The lead moves to the *Inspection* stage, the assigned officer is notified, and the booking appears in **Property Inventory > Site Inspections** with the code.

## 5.3 Client form (the buyer's details) → `POST /api/v1/clients`  (`clients:write`)

| Field | Lands in Tri-OP (client record) |
|---|---|
| `name`, `phone`, `email`, `address` | Name, phone, email, residential address |
| `title`, `gender`, `date_of_birth`, `marital_status`, `nationality`, `state_of_origin`, `occupation`, `employer`, `alternate_phone` | Basic information |
| `nin`, `id_type`, `id_number` | Identification (**stored encrypted**, shown masked) |
| `next_of_kin` `{ name, relationship, phone, email, address }` | Next of kin |
| `referral_code` | The referring realtor (matched to an inducted Associate or Maverick) |
| `signature_name`, `terms_accepted` | The typed signature and acceptance, with today's date |
| `extra` | Any other answers, kept with the record |
| `inspection_code` | Ties the client to that inspection (and its lead) |

If the phone number already belongs to a client, that client is **updated**, not duplicated. Answer: `{ data: { id, created, registration } }`.
Then send the files for that client as multipart form data (field `file`):
`POST /api/v1/clients/{id}/photo` (a picture) and `POST /api/v1/clients/{id}/identity-document` (PDF or picture). Up to 10 MB each.

## 5.4 Realtor application (TARP page) → `POST /api/v1/realtors/applications`  (`realtors:write`)

| Website field | API field | Lands in Tri-OP |
|---|---|---|
| Full name, Phone / WhatsApp, Email | `name`, `phone`, `email` | **TARP Network > Realtors**, stage *Entry registered* |
| City / state | `city_state` | Realtor address |
| Sales experience | `sales_experience` | Kept with the application |
| Were you referred by a TARP realtor? | `referred_by` (the referral code) | The referral source and upline (the referrer earns by the TARP rules) |
| Terms and commission policy | `terms_accepted` (must be `true`) | Acceptance, with the time |
| (campaign link) | `campaign` | A consultant or brand campaign source |

Answer: `{ data: { received, application_id, reference, stage } }`. A phone number already registered is thanked and not repeated (`already_registered: true`). The Realtors Development desk is notified and calls the applicant to book an orientation, as the page says.

## 5.5 Not collected by the API today

* **Newsletter sign-up** (footer): the website sends an email address; Tri-OP has no subscriber list. Decide whether these become leads (`POST /leads` with the source *newsletter*) or stay in the site's own mailing tool.
* **Payment form**: this is **Tri-Pay's**, not Tri-OP's. Tri-OP gets the outcome (section 7).
* **Proof of payment on WhatsApp**: handled in Tri-Pay and WhatsApp, not by the API.

# 6. What Tri-OP collects from Tri-Pay

Tri-Pay sends **signed events** to Tri-OP (`POST /integrations/tripay/webhooks`, headers `x-tripay-timestamp` and `x-tripay-signature`, HMAC-SHA256 of `timestamp.body`, rejected after 5 minutes, every event carries a unique `event_id` so a repeat is ignored).

| Event | What Tri-Pay sends | What Tri-OP does |
|---|---|---|
| `plan.template.synced`, `plan.template.removed` | The estate's payment plans (name, months, deposit %, uplift %) | Keeps the plans each estate can sell on |
| `estate.prices.synced` | The price list by plot size | Updates prices on plots still for sale; old sales keep their price |
| `plan.published` | A sale's instalment schedule | Stores the schedule (must total the price) |
| `payment.pending` | Payment id, sale number, amount, proof link, date | Shows Finance a pending payment |
| `payment.confirmed` | Payment id, sale number, amount, receipt, date | Marks it paid, allocates to instalments, updates the sale and plot, **posts the journal** |
| `payment.rejected` | Payment id, reason | Marks it rejected |
| `deposit.confirmed` | Reservation id | Stops a reservation from expiring |
| `commission.calculated`, `commission.approved` | Realtor, sale, amount | Records and posts the commission |
| `associate.created`, `realtor.stage_changed` | Realtor references, referral code, level | Makes the realtor an Associate or Maverick |
| `ticket.created` | Client's ticket from the Tri-Pay app | Opens a ticket linked to the client and sale |
| `realtor.lead_submitted` | A lead sent by a realtor | Creates a lead owned by that realtor, protected from claims |

And **new**: `POST /api/v1/purchases` (permission `sales:write`), the call Tri-Pay makes after a payer, identified by an inspection code, chooses plots:

```json
{ "inspection_code": "INS-K7M2-Q9XA",
  "plots": [ { "plot_id": "…" }, { "plot_id": "…", "plan_ref": "PLAN-12M" } ],
  "plan_ref": "PLAN-6M", "deposit_kobo": 10000000, "realtor_ref": "…", "external_ref": "TP-ORDER-77" }
```

* Allowed only when the inspection is **completed** (a company setting can relax this), the client form exists, every plot is **in the inspected estate** and **available** (or held for this client).
* **All or nothing:** one sale for each plot, or none.
* Send an `Idempotency-Key` so a retry never sells twice.
* Answer: `{ data: { client_id, inspection_code, sales: [ { sale_id, sale_no, plot_id, price_kobo, deposit_kobo, plan_name, installments } ] } }`. Use `sale_no` as the key for every later payment event.

# 7. What Tri-OP sends out

* To **Tri-Pay** (signed, retried, with an idempotency key): `sale.created`, `plot.transferred`, `plan.restructured`, `plot.revoked`, `ticket.replied`, `ticket.status_changed`, `installment.reminder`, `offline_payment.recorded`, `realtor.inducted`, `estate.sync_requested`.
* To **any web address** you register (**Webhooks**, signed with `X-TriOP-Signature`): `estate.*`, `plot.*` (including `plot.status_changed`, so the website's availability stays current), `lead.*`, `client.*`, `sale.created`, `reservation.*`, `inspection.booked`, `inspection.rescheduled`, `inspection.completed`, `inspection.cancelled`, `ticket.*`, `realtor.*`, `form.submitted`. Each call carries the event, the record as it is now, and what changed. Failures are retried for up to 8 tries with growing waits; the log and **Try Again** are in Admin > Integrations.

# 8. Keys, security and good behaviour

* An administrator makes keys in **Admin > Integrations > API Keys**, one for each system, each with only the permissions it needs, with an optional expiry. The key is shown **once**; a lost key is replaced. Revoke any key at once.
* Typical keys: **Triconna.com**: `inventory:read`, `inspections:write`, `clients:write`, `realtors:write`, `tickets:write`, `leads:write`. **Tri-Pay**: `inventory:read`, `inspections:read`, `sales:read`, `sales:write`, `clients:read`, `realtors:read`.
* Keep keys on the **server side** of each system. Never put one in a web page or an app.
* Limits: 300 calls a minute for each key (`X-RateLimit-Remaining` says what is left); `429` means wait.
* Send an **`Idempotency-Key`** on every write. Sending it again returns the first answer and changes nothing.
* Errors: `400` the input is wrong (the message says how), `401` bad or revoked key, `403` the key lacks the permission, `404` not found, `409` clash (a plot already sold), `422` a rule (not inspected yet), `429` too many.
* Webhook addresses must be `https://` and public. Verify every webhook's signature and ignore repeats by event `id`.
* Everything an integration does is recorded in the audit trail under the actor *Integration (website and Tri-Pay)*.

# 9. Decisions still to confirm

1. **Website field names and option lists** (enquiry topics, sales experience, "best way to reply", the client form's sections 01 to 05) so the mapping in section 5 is exact. The labels seen on the live pages are in the tables above.
2. **Which inspection officer** takes a website booking when the lead has no officer (today it waits for one to be assigned).
3. **Whether payment requires a completed inspection** (it does today; the website says "optional today" and "later required"). It is one company setting.
4. **Newsletter**: leads, or the site's own tool.
5. **The payment gateway and the 10% surcharge**: Tri-Pay's side; Tri-OP receives the plan terms and the confirmed payments.
6. **Second-officer approval for large payments** (Tri-Pay's confirmation screen or Tri-OP's), and the formats for refunds, restructures and plot transfers, as listed in the Tri-Pay contract.
7. **Single sign-on and embedded screens** for Tri-Pay inside Tri-OP.
8. **A sandbox and test keys** for both developers before go-live.
