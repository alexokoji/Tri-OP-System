---
title: "Tri-OP Integration API"
subtitle: "Developer documentation · Version 1 · Triconna Real Estate · 3 December 2026"
---

# 1. Start here

This document is for the developers of the systems that connect to **Tri-OP**, the Triconna operations system: the **Triconna.com website** and **Tri-Pay**. It lists every call you can make, every message Tri-OP sends you, and everything you need to build on your side. You do not need access to Tri-OP itself.

**What you will receive from Triconna**

| You receive | What it is |
|---|---|
| **Base address** | The web address of Tri-OP, for example `https://<tri-op-address>`. Every call in this document starts with it. |
| **API key** | A secret that starts with `triop_live_`. It is shown to Triconna once and passed on to you. One key for each system. |
| **Webhook signing secret** | Only if you want Tri-OP to call you when something changes (section 7). Shown once when the webhook is created. |
| **Shared signing secret for Tri-Pay events** | Only for Tri-Pay (sections 8 and 9). |

**Five minutes to a first call**

1. Check your key works:

```
curl https://<tri-op-address>/api/v1/me -H "Authorization: Bearer triop_live_xxxxxxxx"
```

2. You should get your key's name, its permissions and the company:

```json
{
  "data": {
    "key": { "id": "6f3ed7ab-…", "name": "Triconna website", "scopes": ["inventory:read", "leads:write"] },
    "company": { "id": "39302f17-…", "code": "TRC", "name": "Triconna Real Estate" }
  }
}
```

3. List what is for sale: `GET /api/v1/plots?status=available`.
4. If you want to be told about changes instead of asking, give Triconna a web address (section 7).

**Two directions**

* **You ask Tri-OP** (the API, sections 3 to 6): read estates, plots, prices and sales; send leads, tickets, inspection bookings, client forms, realtor applications and purchases.
* **Tri-OP tells you** (webhooks, section 7): a signed message to your address whenever something changes, so you never have to poll.
* **Tri-Pay only:** Tri-Pay also **sends signed events to Tri-OP** (section 8) and receives Tri-OP's events at its own address (section 9).

**Which system owns what.** Tri-OP is the source of truth for properties, people and inspections. Tri-Pay is the source of truth for money: payments, receipts, plans and commissions. The website shows what Tri-OP says and keeps no copy of its own.

# 2. How every call works

## 2.1 Address and format

* **Base path:** `https://<tri-op-address>/api/v1`. Use **HTTPS** only.
* **Format:** JSON in and out (`Content-Type: application/json`), except the two file uploads, which are multipart.
* **Money** is always a whole number of **kobo** (₦1 = 100 kobo). ₦4,500,000 is `450000000`. Never send decimals.
* **Dates** are `YYYY-MM-DD`. **Times** are `HH:MM` (24 hour). **Timestamps** are ISO 8601 in UTC, for example `2026-12-03T07:04:17.483Z`.
* **IDs** are UUIDs. **Inspection codes** look like `INS-K7M2-Q9XA` and are not case-sensitive.

## 2.2 Your API key

Send the key on every call, in either header:

```
Authorization: Bearer triop_live_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
x-api-key: triop_live_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
```

* A key belongs to one company and has a list of **permissions** (scopes). A call outside them answers `403`.
* A key can have an expiry date and can be switched off at once by Triconna. Tri-OP keeps only a fingerprint of the key, so a lost key is **replaced**, not recovered.
* **Keep the key on your server.** Never put it in a web page, a mobile app or a public repository. If it leaks, tell Triconna and it is revoked straight away.

| Permission | Lets the key |
|---|---|
| `inventory:read` | read estates, plots, prices, plans, plot maps and estate pictures |
| `inspections:read` | look up an inspection code or a form id; list inspections |
| `inspections:write` | book inspections |
| `clients:read` | read clients |
| `clients:write` | register clients, upload their photo and ID, check referral codes |
| `realtors:read` | read realtors and their levels |
| `realtors:write` | send realtor applications |
| `sales:read` | read sales, instalments and payments |
| `sales:write` | create purchases from an inspection code |
| `leads:write` | send leads |
| `tickets:write` | open support tickets |

**Suggested keys.** The website: `inventory:read`, `inspections:write`, `clients:write`, `realtors:write`, `leads:write`, `tickets:write`. Tri-Pay: `inventory:read`, `inspections:read`, `sales:read`, `sales:write`, `clients:read`, `realtors:read`. Each system has its own key with only what it needs.

## 2.3 Lists and paging

List calls answer `{ "data": [ … ], "page": 1, "has_more": true }`. Use `page` (from 1) and `page_size` (default 25, largest 200). Keep asking for the next page while `has_more` is `true`.

## 2.4 Safe retries: `Idempotency-Key`

On every `POST` that creates something, send a header `Idempotency-Key: <a unique string you make up>` (up to 120 characters), for example the form's own submission id. If the same key is sent again, Tri-OP returns the **first answer again** (with the header `Idempotent-Replay: true`) and creates **nothing new**. This makes a double click, a timeout or a retry harmless. Only successful calls are remembered, so after an error you can retry with the same key.

## 2.5 Limits

* **300 calls a minute for each key.** Every answer carries `X-RateLimit-Remaining`. Past the limit the answer is `429`; wait a minute.
* An inspection-code lookup that names **10 unknown codes in a minute** is stopped for a minute.
* Uploaded files: up to **15 MB** each.

## 2.6 Errors

| Status | Meaning | What to do |
|---|---|---|
| `400` | The input is wrong. The message and `errors` say which field | Fix the input |
| `401` | No key, a wrong key, a revoked key or an expired key | Check the key |
| `403` | The key does not have the permission this call needs | Ask Triconna to add it |
| `404` | Not found (a plot, a code, an estate) | Check the id |
| `409` | A clash: the plot was just taken | Show the user something else |
| `422` | A rule stopped it, for example "the inspection has not been done yet" | Show the message |
| `429` | Too many calls | Wait and retry |
| `5xx` | Our side. Rare | Retry later with the same `Idempotency-Key` |

Examples of the body:

```json
{ "message": "Send your API key as \"Authorization: Bearer <key>\" or in the x-api-key header", "error": "Unauthorized", "statusCode": 401 }
{ "message": "Sale not found", "error": "Not Found", "statusCode": 404 }
{ "statusCode": 400, "message": "Validation failed",
  "errors": [ { "path": ["name"], "message": "String must contain at least 2 character(s)", "code": "too_small" } ] }
```

# 3. Read the properties

All of these need `inventory:read`.

## 3.1 `GET /api/v1/estates`

Every estate. Optional: `?status=active`, `page`, `page_size`.

```json
{
  "data": [
    {
      "id": "1e8072ea-e268-4695-95a6-902a016028da",
      "code": "ACH",
      "name": "Achievers Estate",
      "location": "Lagos–Ibadan corridor",
      "status": "active",
      "tripay_estate_ref": "TP-EST-ACH",
      "description": null,
      "promo": null,
      "inspection_schedule": null,
      "title_type": "C of O",
      "initial_deposit_kobo": null,
      "website_visible": true,
      "plots_total": 20,
      "plots_available": 19,
      "plots_reserved": 0,
      "plots_sold": 1,
      "title_types": ["C of O", "Deed of Assignment", "Governor's Consent"],
      "prices": [{ "size_sqm": 450, "price_kobo": 405000000 }, { "size_sqm": 500, "price_kobo": 450000000 }],
      "plans": [
        {
          "plan_ref": "TP-ACH-OUT",
          "name": "Outright payment",
          "months": 0,
          "deposit_pct": 0,
          "uplift_pct": 0
        },
        {
          "plan_ref": "TP-ACH-12M",
          "name": "12-month plan",
          "months": 12,
          "deposit_pct": 30,
          "uplift_pct": 10
        }
      ],
      "images": [ ],
      "plot_map_available": false,
      "price_from_kobo": 405000000,
      "instalments_available": true
    }
  ],
  "page": 1,
  "has_more": false
}
```

* `prices` is the price list by plot size. `plans` are the payment plans: `months` (0 means outright), `deposit_pct` (the initial deposit as a percentage) and `uplift_pct` (the surcharge on the balance, for example 10).
* `website_visible` says whether the estate should be shown on the website. `images` holds picture ids to fetch with `GET /files/{id}`.

## 3.2 `GET /api/v1/estates/{id}`

One estate, with the same fields.

## 3.3 `GET /api/v1/estates/{id}/layout`

The plot map: the survey-plan picture and a marker for each plot.

```json
{ "data": { "estate_id": "1e8072ea-…", "image": null, "markers": [ ] } }
```

Each marker gives the plot, its position as percentages (`x`, `y`) of the picture, its status and size class. `image` is a file id for `GET /files/{id}`.

## 3.4 `GET /api/v1/files/{id}`

Returns the picture or survey plan itself (the file's own content type). Only estate pictures and survey plans can be fetched this way. Cacheable for an hour.

## 3.5 `GET /api/v1/plots`

Filters: `estate_id`, `status`, `size_class` (`mini`, `standard`, `premium`), `min_price_kobo`, `max_price_kobo`, `page`, `page_size`.

```json
{
  "data": [
    {
      "id": "3008d02f-c794-429a-b24c-9214698efbf1",
      "plot_number": "A1",
      "block": "Block A",
      "size_sqm": 600,
      "price_kobo": 540000000,
      "status": "available",
      "title_type": "C of O",
      "estate_id": "1e8072ea-…",
      "estate_code": "ACH",
      "estate_name": "Achievers Estate",
      "size_class": "premium"
    }
  ],
  "standard_plot_sqm": { "min": 450, "max": 465 },
  "page": 1,
  "has_more": true
}
```

* `size_class`: below the standard range is `mini`, inside it `standard`, above it `premium`. The range is returned as `standard_plot_sqm`.
* **Status** is one of `available`, `reserved`, `allocated`, `paid`, `documented`, `withheld`, `revoked`. A website should offer **`available`** plots, show `reserved` as held, and show `allocated`, `paid` and `documented` as sold.

## 3.6 `GET /api/v1/plots/{id}`

One plot, with the same fields and `survey_number`.

# 4. Inspections and the inspection code

An **inspection code** is the key that ties a visitor to an inspection. Tri-OP makes one for every booking and sends it to the person by SMS and email. A person who books two inspections has two codes.

## 4.1 `POST /api/v1/inspections` · `inspections:write`

The website's inspection form. Tri-OP finds or creates the person as a lead, books the inspection and sends the code.

| Field | Required | Notes |
|---|---|---|
| `name` | yes | 2 to 200 characters |
| `phone` | yes | Nigerian numbers accepted in the usual forms (`0803…`, `+234803…`) |
| `email` | no | |
| `location` | no | where the person lives |
| `estate_id` or `estate_code` | **one of them** | the estate to inspect |
| `plot_ids` | no | plots the person likes (must belong to that estate) |
| `preferred_date` | yes | `YYYY-MM-DD`, today or later |
| `preferred_time` | no | `HH:MM`, default `10:00` |
| `mode` | no | `physical` (default) or `virtual` |
| `notes`, `campaign` | no | |

```json
{
  "data": {
    "inspection_id": "625f07cf-…",
    "subscription_id": "625f07cf-…",
    "checkout_url": null,
    "inspection_code": "INS-RBWX-Y6EM",
    "estate": { "id": "1e8072ea-…", "code": "ACH", "name": "Achievers Estate" },
    "scheduled_date": "2026-12-08",
    "scheduled_time": "10:00",
    "mode": "physical",
    "code_sent": true
  }
}
```

`subscription_id` is the id of the form (it equals `inspection_id`). When Tri-Pay's checkout address is configured, `checkout_url` holds the link for the "Continue to payment" button.

## 4.2 `GET /api/v1/inspection-codes/{code}` · `inspections:read`

Everything a code opens. Tri-Pay calls this to fill its payment page.

```json
{
  "data": {
    "subscription_id": "625f07cf-…",
    "checkout_url": null,
    "submitted_at": "2026-12-03T07:04:17.483Z",
    "code": "INS-RBWX-Y6EM",
    "inspected": false,
    "can_proceed_to_payment": false,
    "inspection": {
      "id": "625f07cf-…",
      "status": "scheduled",
      "result": null,
      "mode": "physical",
      "source": "website",
      "scheduled_date": "2026-12-08",
      "scheduled_time": "10:00",
      "completed_at": null,
      "cancel_reason": null,
      "officer_name": "Sade Sales Executive",
      "notes_for_client": null
    },
    "person": {
      "type": "client",
      "id": "703ebda0-…",
      "name": "Ngozi Eze",
      "phone": "08031234567",
      "email": "ngozi@example.com",
      "address": "12 Admiralty Way, Lekki",
      "profile": {
        "gender": "female",
        "date_of_birth": "1990-04-02",
        "nin_masked": "*******8901",
        "id_number_masked": null,
        "next_of_kin": { "name": "Chidi Eze", "relationship": "Brother", "phone": "08039876543" }
      }
    },
    "referral": null,
    "form": {
      "terms_accepted": true,
      "signature_name": "Ngozi Eze",
      "signed_on": "2026-12-03",
      "extra": null
    },
    "registration": {
      "client_registered": true,
      "identification": true,
      "next_of_kin": true,
      "passport_photo": false,
      "id_document": false,
      "terms_signed": true
    },
    "estate": { "…": "the estate as in 3.1, with prices and plans" },
    "chosen_plots": [ ],
    "history": { "…": "their other inspections and purchases" }
  }
}
```

* **`can_proceed_to_payment` is the gate.** It is `true` only once the officer has recorded the inspection as **completed**. Do not take a payment before it is `true`.
* `result` is `interested`, `undecided` or `not_interested` once the inspection is done. `status` is `scheduled`, `completed` or `cancelled`.
* `registration` is the checklist of what is still missing before the person can buy.
* Full NIN and ID numbers are **never** returned, only masked.
* Before the client form is filled, `person.type` is `lead` instead of `client`.

## 4.3 `GET /api/v1/subscriptions/{id}` · `inspections:read`

The same answer, found by the form's unique id (what the checkout link carries) instead of by code.

## 4.4 `GET /api/v1/inspections` · `inspections:read`

Filters: `status`, `estate_id`, `client_id`, `created_since` (a timestamp), `page`, `page_size`. Each row: `id`, `code`, `status`, `result`, `mode`, `source`, `scheduled_date`, `scheduled_time`, `estate_id`, `estate_name`, `client_id`, `lead_id`, `created_at`, `completed_at`.

# 5. People: clients, leads, tickets, realtors

## 5.1 `POST /api/v1/clients` · `clients:write`

The client form. Creates the client, or **updates** the one who already has this phone number. Send `inspection_code` to tie the client to that inspection.

| Field | Notes |
|---|---|
| `name`, `phone` | required |
| `email`, `address`, `title`, `alternate_phone` | |
| `gender` | `male`, `female` or `other` |
| `date_of_birth` | `YYYY-MM-DD` |
| `marital_status`, `nationality`, `state_of_origin`, `occupation`, `employer` | |
| `nin` | exactly 11 digits. Stored encrypted |
| `id_type`, `id_number` | stored encrypted |
| `next_of_kin` | `{ "name", "relationship", "phone", "email", "address" }` |
| `referral_code` | a realtor's code. **A code that is not valid stops the form** (`400`, `"field": "referral_code"`, `"is-valid": false`) and nothing is saved |
| `signature_name`, `terms_accepted` | the typed signature and the acceptance |
| `inspection_code` | ties the client to that inspection |
| `extra` | any other answers, kept with the record |

```json
{
  "data": {
    "id": "703ebda0-…",
    "created": true,
    "subscription_id": "625f07cf-…",
    "checkout_url": null,
    "registration": {
      "client_registered": true,
      "identification": true,
      "next_of_kin": true,
      "passport_photo": false,
      "id_document": false,
      "terms_signed": true
    }
  }
}
```

## 5.2 `POST /api/v1/clients/{id}/photo` and `POST /api/v1/clients/{id}/identity-document` · `clients:write`

Multipart form data with one field named `file`. The photo must be a PNG, JPG, GIF or WebP picture; the ID document may also be a PDF.

```
curl -X POST https://<tri-op-address>/api/v1/clients/703ebda0-…/photo -H "Authorization: Bearer triop_live_…" -F "file=@passport.jpg"
```

The answer is `{ "data": { "id": "…", "registration": { … } } }`, so you can see what is still missing.

## 5.3 `GET /api/v1/referral-codes/{code}` · `clients:write`

Is a realtor's referral code valid? Call it as the person types, so a wrong code is caught before the form is sent.

```json
{ "is-valid": true, "data": { "code": "AB12CD", "valid": true } }
```

## 5.4 `GET /api/v1/clients` and `GET /api/v1/clients/{id}` · `clients:read`

Filters: `phone`, `q` (name or email), `page`, `page_size`. Each client: `id`, `name`, `phone`, `email`, `created_at` (the single client also has `address`).

## 5.5 `POST /api/v1/leads` · `leads:write`

| Field | Notes |
|---|---|
| `name` | required |
| `phone` or `email` | at least one |
| `source` | default `website` |
| `campaign`, `property_interest`, `location` | |
| `budget_kobo` | whole kobo |
| `ready_for_inspection` | `true` or `false` |

```json
{ "data": { "id": "4829041a-…", "is_duplicate": false, "existing_client": false } }
```

A person already in the system is flagged `is_duplicate` and is not repeated.

## 5.6 `POST /api/v1/tickets` · `tickets:write`

The enquiry form.

| Field | Notes |
|---|---|
| `subject` | required, 3 to 200 characters |
| `description` | the message |
| `category` | one of `payment`, `allocation`, `site`, `complaint`, `account`, `enquiry` |
| `requester_name`, `requester_phone`, `requester_email` | a phone that belongs to a client links the ticket to that client |

```json
{ "data": { "id": "33431b2e-…", "ticket_no": "TKT-2027-00006" } }
```

Show `ticket_no` to the person as their reference number.

## 5.7 `POST /api/v1/realtors/applications` · `realtors:write`

The TARP application form.

| Field | Notes |
|---|---|
| `name`, `phone`, `email`, `city_state` | required |
| `sales_experience` | |
| `referred_by` | the referral code of the realtor who invited them |
| `campaign` | |
| `terms_accepted` | **must be `true`** |

```json
{
  "data": { "received": true, "application_id": "…", "reference": "A1B2C3D4", "stage": "entry_registered" }
}
```

A phone number that is already registered is thanked and not repeated: `{ "data": { "received": true, "already_registered": true } }`. Nothing is revealed about who is registered.

## 5.8 `GET /api/v1/realtors` · `realtors:read`

Filters: `level` (`associate` or `maverick`), `stage`, `page`, `page_size`. Each realtor: `id`, `name`, `phone`, `email`, `stage`, `referral_code`, `tripay_realtor_ref`, `upline_id`, `created_at`.

# 6. Sales and purchases

## 6.1 `POST /api/v1/purchases` · `sales:write`

For **Tri-Pay**, when a person identified by an inspection code has chosen plots. Tri-OP makes **one sale for each plot**, in the client's name, and moves each plot to *allocated*.

```json
{
  "inspection_code": "INS-K7M2-Q9XA",
  "plots": [{ "plot_id": "3008d02f-…" }, { "plot_id": "…", "plan_ref": "TP-ACH-12M" }],
  "plan_ref": "TP-ACH-6M",
  "deposit_kobo": 10000000,
  "realtor_ref": "…",
  "external_ref": "TP-ORDER-77"
}
```

| Field | Notes |
|---|---|
| `inspection_code` | required |
| `plots` | required, 1 to 20 items. Each has `plot_id` and optionally its own `plan_ref` |
| `plan_ref` | the default plan for plots that do not name one |
| `deposit_kobo` | the deposit, if it differs from the plan |
| `realtor_ref` | the realtor who gets the commission |
| `external_ref` | your own order reference. Kept on the sale |

```json
{
  "data": {
    "client_id": "703ebda0-…",
    "inspection_code": "INS-K7M2-Q9XA",
    "sales": [
      {
        "sale_id": "…",
        "sale_no": "SAL-2027-00007",
        "plot_id": "3008d02f-…",
        "price_kobo": 540000000,
        "deposit_kobo": 162000000,
        "plan_name": "12-month plan",
        "installments": [{ "seq": 1, "due_date": "2026-12-03", "amount_kobo": 162000000 }]
      }
    ]
  }
}
```

Rules:

* The inspection must be **completed** (a company setting can relax this) and the client form must exist (otherwise `422`).
* Every plot must be in the **estate that was inspected** and must be **available** (or held for this client). Otherwise `422` or `409`.
* **All or nothing:** one sale for each plot, or none.
* Send an `Idempotency-Key` so a retry never sells twice.
* **`sale_no` is the key for everything after this.** Every later payment event refers to the sale by `sale_no` (as `sale_ref`).

## 6.2 `GET /api/v1/sales` and `GET /api/v1/sales/{id}` · `sales:read`

Filters: `status`, `client_id`, `created_since`, `page`, `page_size`.

```json
{
  "data": [
    {
      "id": "c943e839-…",
      "sale_no": "SAL-2027-00006",
      "status": "completed",
      "client_id": "7037100c-…",
      "plot_id": "1f56daa0-…",
      "estate_id": "80defe61-…",
      "plan_ref": "TP-PLAN-6M",
      "price_kobo": 492480000,
      "deposit_kobo": 0,
      "paid_kobo": 492480000,
      "balance_kobo": 0,
      "realtor_ref": null,
      "tripay_ref": "TP-SAL-2027-00006",
      "created_at": "2026-12-03T07:03:36.268Z"
    }
  ],
  "page": 1,
  "has_more": true
}
```

`GET /sales/{id}` adds `installments` (`seq`, `due_date`, `amount_kobo`, `paid_kobo`) and `payments` (`id`, `amount_kobo`, `status`, `paid_on`, `created_at`).

# 7. Webhooks: Tri-OP tells you

Instead of asking again and again, give Triconna a web address. Tri-OP sends a signed `POST` to it whenever something you chose changes.

## 7.1 What Triconna needs from you

* An **`https://` address** that is reachable from the internet (private-network addresses are refused, and Tri-OP does not follow redirects).
* **Which events** you want: individual events, a group such as `plot.*`, or everything.
* A name for the webhook and a contact person, so Triconna can reach you if it keeps failing.

Triconna then adds it in **Admin > Integrations > Webhooks**. Tri-OP shows the **signing secret once**: Triconna passes it to you. **Send Test** sends a `webhook.test` event straight away and shows what your server answered.

## 7.2 Events

| Event | When |
|----------|---------------|
| `estate.created`, `estate.updated`, `estate.deleted`, `estate.prices_synced` | An estate was added, changed, removed, or its prices changed |
| `plot.created`, `plot.updated`, `plot.status_changed`, `plot.deleted` | A plot was added, changed (size, price, number), changed status, or removed |
| `lead.created`, `lead.updated`, `lead.stage_changed` | A lead was created, changed or moved stage |
| `client.created`, `client.updated` | A client was added or changed |
| `sale.created` | A sale was made |
| `reservation.created`, `reservation.released` | A plot was reserved or the reservation was released |
| `inspection.booked`, `inspection.rescheduled`, `inspection.completed`, `inspection.cancelled` | An inspection (with its code) was booked, moved, done or cancelled |
| `ticket.created`, `ticket.status_changed` | A ticket was opened or changed status |
| `realtor.registered`, `realtor.stage_changed` | A realtor registered or changed stage or level |
| `form.submitted` | A response arrived on a form made in Tri-OP |
| `webhook.test` | A test sent by Triconna |

For a website the useful ones are **`plot.status_changed`** and **`estate.prices_synced`** (keep the pages current) and **`inspection.completed`**.

## 7.3 What a delivery looks like

Every delivery is a `POST` with a JSON body:

```json
{
  "id": "7a1c…",
  "type": "plot.status_changed",
  "created_at": "2026-12-03T09:30:00.000Z",
  "company": { "id": "39302f17-…", "code": "TRC" },
  "data": {
    "entity": "plot",
    "id": "3008d02f-…",
    "action": "plot.status_changed",
    "current": {
      "plot_number": "A1",
      "status": "reserved",
      "size_sqm": 600,
      "size_class": "premium",
      "price_kobo": 540000000,
      "estate_code": "ACH"
    },
    "before": { },
    "after": { }
  }
}
```

* `id` is the same for every receiver of this event. `data.current` is the record as it is now (`null` for a deletion). `before` and `after` show what changed where Tri-OP knows it.
* Headers: `Content-Type: application/json`, `User-Agent: Tri-OP-Webhooks/1`, `X-TriOP-Event` (the type), `X-TriOP-Delivery` (unique for each delivery), `X-TriOP-Timestamp` (unix seconds), `X-TriOP-Signature`.

## 7.4 Check the signature (always)

`X-TriOP-Signature` is the hex **HMAC-SHA256**, using your signing secret, of the text `"<timestamp>.<raw request body>"`. Use the **raw** body exactly as received, before any JSON parsing. Reject anything whose timestamp is more than five minutes old.

**Node.js**

```js
const crypto = require('crypto');
function verify(rawBody, headers, secret) {
  const ts = headers['x-triop-timestamp'];
  if (Math.abs(Date.now() / 1000 - Number(ts)) > 300) return false;
  const expected = crypto.createHmac('sha256', secret).update(`${ts}.${rawBody}`).digest('hex');
  const given = headers['x-triop-signature'] || '';
  return given.length === expected.length && crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(given));
}
```

**PHP**

```php
$raw = file_get_contents('php://input');
$ts  = $_SERVER['HTTP_X_TRIOP_TIMESTAMP'];
$ok  = abs(time() - (int)$ts) <= 300
    && hash_equals(hash_hmac('sha256', $ts . '.' . $raw, $secret), $_SERVER['HTTP_X_TRIOP_SIGNATURE'] ?? '');
```

**Python**

```python
import hmac, hashlib, time
def verify(raw_body: bytes, headers, secret: str) -> bool:
    ts = headers.get("X-TriOP-Timestamp", "")
    if abs(time.time() - int(ts)) > 300: return False
    expected = hmac.new(secret.encode(), ts.encode() + b"." + raw_body, hashlib.sha256).hexdigest()
    return hmac.compare_digest(expected, headers.get("X-TriOP-Signature", ""))
```

## 7.5 Answer, retries and repeats

* Answer with any **`2xx`** quickly, and do your work afterwards. Anything else, or no answer within **10 seconds**, counts as a failure.
* Tri-OP tries again after 10 s, 20 s, 40 s, and so on up to an hour, **8 tries in all**, then marks the delivery failed. An address that fails 40 times in a row is switched off, with the reason shown. Triconna can see every attempt and press **Try Again**.
* Delivery is **at least once**, so you may get the same event twice. Use the event `id` (or `X-TriOP-Delivery`) to ignore repeats, and make your handler safe to run twice.
* Order is not guaranteed. Use `created_at`, or read the record again with the API, when order matters.

# 8. Tri-Pay sends events to Tri-OP

*Only Tri-Pay uses this section.* Money events, plan and price changes, and Tri-Pay's tickets and realtors reach Tri-OP as signed events.

**Address:** `POST https://<tri-op-address>/integrations/tripay/webhooks`

**Headers**

| Header | Value |
|---|---|
| `Content-Type` | `application/json` |
| `x-tripay-timestamp` | unix seconds now |
| `x-tripay-signature` | hex HMAC-SHA256, with the **shared secret**, of `"<timestamp>.<raw body>"` |

Requests older than **5 minutes** are refused (`401`).

**Body**

```json
{
  "event_id": "unique for this event",
  "type": "payment.confirmed",
  "company_code": "TRC",
  "data": { }
}
```

* `event_id` is the idempotency key. A repeat answers `{ "status": "duplicate" }` with HTTP 200 and changes nothing.
* `company_code` is `TRC`.
* A non-`2xx` answer means **retry**. An event that failed is processed again when sent again with the same `event_id`.
* Money is whole kobo. Nothing counts as paid until `payment.confirmed`.

| `type` | `data` | What Tri-OP does |
|-------------|--------------------|-----------------|
| `plan.template.synced` | `estate_ref`, `plans: [ { plan_ref, name, months, deposit_pct, uplift_pct, active } ]`, optional `replace_all: true` (switches off plans not listed). Or one plan's fields beside `estate_ref` | Keeps the payment plans each estate can sell on |
| `plan.template.removed` | `estate_ref`, `plan_ref` | Switches that plan off |
| `estate.prices.synced` | `estate_ref`, `prices: [ { size_sqm, price_kobo } ]` | Updates the price list. Plots still for sale follow the new price; sales already made keep theirs |
| `plan.published` | `sale_ref`, `installments: [ { due_date, amount_kobo } ]`, `tripay_ref?` | Stores the instalment schedule. Must total the sale price. Cannot replace a plan that already has payments |
| `payment.pending` | `payment_id`, `sale_ref`, `amount_kobo`, `proof_url?`, `paid_on?` | Shows Finance a pending payment. Not counted as paid |
| `payment.confirmed` | `payment_id`, `sale_ref`, `amount_kobo`, `receipt_ref?`, `confirmed_at?` | Marks it paid, allocates it to the oldest instalments first, updates the sale and plot, **posts it to the books**. Safe to send twice. `422` if it is more than the balance |
| `payment.rejected` | `payment_id`, `reason?` | Marks it rejected (a confirmed payment cannot be rejected: `409`) |
| `deposit.confirmed` | `reservation_id` | Stops a reservation from expiring |
| `commission.calculated` | `commission_id`, `sale_ref?`, `realtor_ref`, `amount_kobo` | Records the commission line |
| `commission.approved` | as above, plus `approved_by?` | Posts the commission payable, once |
| `associate.created` | `realtor_ref` (the Tri-OP realtor id Tri-OP sent), `tripay_realtor_ref`, `referral_code` | The realtor becomes an Associate; the referral code becomes valid on the client form |
| `realtor.stage_changed` | `tripay_realtor_ref`, `stage` (`inducted`, `maverick`, `inactive`, `exited`) | Mirrors level changes made in Tri-Pay |
| `ticket.created` | `ticket_ref`, `subject`, `description?`, `category?`, `sale_ref?`, `client_phone?`, `client_email?`, `client_name?` | Opens a support ticket linked to the client and sale |
| `realtor.lead_submitted` | `name`, `phone?`, `email?`, `realtor_ref`, `campaign?`, `property_interest?` | Creates a lead owned by that realtor, protected from conflicting claims |

`estate_ref` is **Tri-Pay's own reference for the estate** (shown as `tripay_estate_ref` in `GET /estates`). The estate code is accepted too.

**Answers:** `200 { "status": "processed", "type": "…" }`, `200 { "status": "duplicate" }`, `400` (wrong body or unknown `company_code`), `401` (bad signature or old timestamp), `404` (unknown estate), `409`/`422` (a rule, for example the payment is more than the balance).

# 9. Tri-OP sends events to Tri-Pay

*Only Tri-Pay uses this section.* Tri-OP delivers these from a queue, with retries.

**Address (Tri-Pay's):** `POST <Tri-Pay base address>/v1/events`

| Header | Value |
|---|---|
| `Content-Type` | `application/json` |
| `idempotency-key` | unique for this message. The same key means the same message: ignore repeats |
| `x-triop-timestamp` | unix seconds |
| `x-triop-signature` | hex HMAC-SHA256, with the **shared secret**, of `"<timestamp>.<raw body>"` |
| `Authorization` | `Bearer <Tri-Pay API key>`, if Tri-Pay gives Triconna one |

**Body:** `{ "topic": "sale.created", "payload": { … } }`. Answer `2xx` to confirm. Any other answer is retried with a growing delay, **8 tries in all**.

| `topic` | `payload` |
|-----|---------------|
| `sale.created` | `sale_ref`, `client { name, phone, email }`, `plot { id, number, estate_ref, estate, size_sqm }`, `plan_ref`, `price_kobo`, `deposit_kobo`, `realtor_ref`, and where a plan applies `list_price_kobo` and `installments [ { due_date, amount_kobo } ]` |
| `plot.transferred` | `sale_ref`, `request_ref`, `plot`, `from_client`, `to_client`, `reason` |
| `plan.restructured` | `sale_ref`, `request_ref`, `plan_ref`, `plan`, `balance_kobo`, `reason`, `installments [ { due_date, amount_kobo, paid_kobo } ]` |
| `plot.revoked` | `sale_ref`, `request_ref`, `plot`, `client`, `paid_kobo`, `refund_kobo`, `outstanding_written_off_kobo`, `reason`, `plot_released` |
| `installment.reminder` | `sale_ref`, `installment_seq`, `due_date`, `outstanding_kobo`, `days_overdue`, `client_name` (asks Tri-Pay to remind the client) |
| `offline_payment.recorded` | `sale_ref`, `payment_ref`, `amount_kobo`, `channel`, `paid_on` (a cash or bank payment approved by a second officer) |
| `commission.paid` | `commission_id`, `realtor_ref`, `amount_kobo`, `paid_on` |
| `ticket.replied` | `ticket_ref`, `message`, `agent` (a staff reply to a ticket the client raised in Tri-Pay) |
| `ticket.status_changed` | `ticket_ref`, `status` (`resolved`, `closed`), `resolution?` |
| `realtor.inducted` | `realtor_ref`, `name`, `phone`, `email`, `source`, `upline_ref`, `upline_referral_code`, `referral_earner { type, realtor_ref }`. Tri-Pay creates the Associate and replies with `associate.created` |
| `estate.sync_requested` | `estate_ref`, `estate`. Tri-OP asks Tri-Pay to send that estate's plans and prices again |

Tri-OP also calls Tri-Pay **while a person types a referral code**: `GET <referral address>?realtor-ref-code=<code>`, answered with `{ "is-valid": true }` or `{ "is-valid": false }`. If Tri-Pay cannot be reached, Tri-OP falls back to its own realtor list.

# 10. How it fits together

## 10.1 The website

1. **Show properties.** `GET /estates`, `/plots?status=available`, `/estates/{id}/layout`, `/files/{id}`. Keep them current by listening to `plot.status_changed` and `estate.prices_synced`.
2. **Enquiry.** `POST /tickets` (or `POST /leads`). Show the `ticket_no`.
3. **Book an inspection.** `POST /inspections`. The code is already on its way to the person by SMS and email; you may show it too.
4. **Client form.** As the person types a referral code, `GET /referral-codes/{code}`. On submit `POST /clients` with the `inspection_code`, then `POST /clients/{id}/photo` and `/identity-document`.
5. **Realtor page.** `POST /realtors/applications`.
6. **Make payment.** Ask for the inspection code and hand over to Tri-Pay.

## 10.2 Tri-Pay

1. The person arrives with an **inspection code**. `GET /inspection-codes/{code}`. Fill the page from it. Stop unless `can_proceed_to_payment` is `true`.
2. Show the estate's `prices` and `plans` and the person's `chosen_plots`. Check each plot is still `available` (`GET /plots/{id}`).
3. The person chooses and pays. `POST /purchases` (with an `Idempotency-Key`). Keep each `sale_no`.
4. Send the plan and each payment as signed events (section 8), keyed by `sale_no`: `plan.published`, `payment.pending`, `payment.confirmed`.
5. Listen for Tri-OP's events at your own address (section 9), and keep plans and prices current with `plan.template.synced` and `estate.prices.synced`.

# 11. What each side must provide

## 11.1 What Triconna gives you

| Item | For |
|---|---|
| Base address of Tri-OP | everyone |
| An API key with the right permissions | everyone |
| A webhook signing secret (shown once) | anyone receiving Tri-OP's events (section 7) |
| The shared signing secret for Tri-Pay events | Tri-Pay (sections 8 and 9) |
| The company code `TRC` | Tri-Pay |

## 11.2 What you give Triconna

| Item | Why |
|---|---|
| A **webhook address** (`https://`, public) and the **events** you want | So Tri-OP can send you events (section 7) |
| A contact person and an email for failures | So you can be reached if deliveries keep failing |
| **Tri-Pay only:** the address Tri-OP should send events to (`<base>/v1/events`) | Section 9 |
| **Tri-Pay only:** an API key for that address, if you require one | Sent as `Authorization: Bearer …` |
| **Tri-Pay only:** the address that checks a referral code, and the checkout address that takes `?id=<subscription id>` | Section 5.3 and the "Continue to payment" button |
| **Tri-Pay only:** the shared signing secret you will use, or agreement to use the one Triconna sends | Both directions use one secret |
| The addresses your servers call from, if you filter by IP | Tri-OP does not filter incoming calls by address |

## 11.3 Before you go live

* [ ] `GET /me` works and lists the permissions you expect.
* [ ] Every `POST` sends an `Idempotency-Key`.
* [ ] You handle `401`, `403`, `404`, `409`, `422` and `429` without crashing.
* [ ] You verify the signature of **every** webhook and ignore repeats by event id.
* [ ] Your webhook answers `2xx` within 10 seconds.
* [ ] The key is only on your server.
* [ ] You send a test event or booking and see it in Tri-OP (Triconna can confirm). Use **Send Test** on your webhook.

There is no separate sandbox today: you work against the live address with your key, so use clearly marked test names and phone numbers, and tell Triconna so the test records can be removed. A test environment can be arranged on request.

# 12. Reference

**Statuses.** Plot: `available`, `reserved`, `allocated`, `paid`, `documented`, `withheld`, `revoked`. Inspection: `scheduled`, `completed`, `cancelled`; result `interested`, `undecided`, `not_interested`. Inspection mode: `physical`, `virtual`. Realtor level: `associate`, `maverick`. Realtor stage (Tri-Pay): `inducted`, `maverick`, `inactive`, `exited`.

**Which permission each call needs**

| Call | Permission |
|---|---|
| `GET /me` | any key |
| `GET /estates`, `/estates/{id}`, `/estates/{id}/layout`, `/files/{id}`, `/plots`, `/plots/{id}` | `inventory:read` |
| `GET /inspection-codes/{code}`, `/subscriptions/{id}`, `/inspections` | `inspections:read` |
| `POST /inspections` | `inspections:write` |
| `GET /clients`, `/clients/{id}` | `clients:read` |
| `POST /clients`, `/clients/{id}/photo`, `/clients/{id}/identity-document`, `GET /referral-codes/{code}` | `clients:write` |
| `GET /realtors` | `realtors:read` |
| `POST /realtors/applications` | `realtors:write` |
| `GET /sales`, `/sales/{id}` | `sales:read` |
| `POST /purchases` | `sales:write` |
| `POST /leads` | `leads:write` |
| `POST /tickets` | `tickets:write` |

**Everything an integration does is recorded** in Tri-OP's audit trail under the actor *Integration (website and Tri-Pay)*.

**Questions.** Write to Triconna with your key's name, the time of the call, and the error body you saw.
