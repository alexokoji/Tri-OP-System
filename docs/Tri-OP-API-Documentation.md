---
title: "Tri-OP Integration API"
subtitle: "Developer documentation · Version 1 · Triconna Real Estate · 3 December 2026"
---

# 1. Start here

This document is for the developers of the systems that connect to **Tri-OP**, the Triconna operations system: the **Triconna.com website** and **Tri-Pay**. It lists every call you can make, every message Tri-OP sends you, and everything you need to build on your side. You do not need access to Tri-OP itself.

**Connection details (copy these)**

| | |
|---|---|
| **Tri-OP address** | `https://ops.triconna.com` |
| **API base** | `https://ops.triconna.com/api/v1` |
| **Your key goes in this header** | `Authorization: Bearer YOUR_API_KEY` |
| **Format** | JSON in, JSON out. Money in whole kobo |

`YOUR_API_KEY` is the only thing you have to replace. Triconna gives you the key (it starts with `triop_live_`). Nothing else in the examples needs changing.

**What Triconna gives you**

| You receive | What it is |
|---|---|
| **API key** | One key for each system, with only the permissions it needs. Shown to Triconna once and passed on to you |
| **Webhook signing secret** | Only if you want Tri-OP to call you when something changes (section 7). Shown once when the webhook is created |
| **Shared signing secret** | Only for Tri-Pay: it signs the events in both directions (sections 8 and 9) |

**Files that come with this document** (import them, do not retype anything)

| File | Use it to |
|---|---|
| `Tri-OP-API-v1.postman_collection.json` | Import into **Postman** (or Insomnia). The address is already set. Paste your key into the variable `api_key` and press Send |
| `Tri-OP-API-v1.openapi.json` | The same API as an **OpenAPI 3** file. Import it into Swagger UI, Postman or Insomnia, or generate a client in your language |
| `api-examples/` | Working code to copy: a Tri-OP client in **JavaScript, Python and PHP**, and a signed-event sender for Tri-Pay in the same three languages (section 14) |

**Two minutes to a first call**

1. Check your key works (replace only `YOUR_API_KEY`):

```
curl https://ops.triconna.com/api/v1/me -H "Authorization: Bearer YOUR_API_KEY"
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

3. List what is for sale: `curl "https://ops.triconna.com/api/v1/plots?status=available" -H "Authorization: Bearer YOUR_API_KEY"`.
4. Every other call is in section 13, ready to paste. If you want to be told about changes instead of asking, give Triconna a web address (section 7).

**Two directions**

* **You ask Tri-OP** (the API, sections 3 to 6): read estates, plots, prices and sales; send leads, tickets, inspection bookings, client forms, realtor applications and purchases.
* **Tri-OP tells you** (webhooks, section 7): a signed message to your address whenever something changes, so you never have to poll.
* **Tri-Pay only:** Tri-Pay also **sends signed events to Tri-OP** (section 8) and receives Tri-OP's events at its own address (section 9).

**Which system owns what.** Tri-OP is the source of truth for properties, people and inspections. Tri-Pay is the source of truth for money: payments, receipts, plans and commissions. The website shows what Tri-OP says and keeps no copy of its own.

# 2. How every call works

## 2.1 Address and format

* **Base path:** `https://ops.triconna.com/api/v1`. Use **HTTPS** only.
* **Format:** JSON in and out (`Content-Type: application/json`), except the two file uploads, which are multipart.
* **Money** is always a whole number of **kobo** (₦1 = 100 kobo). ₦4,500,000 is `450000000`. Never send decimals.
* **Dates** are `YYYY-MM-DD`. **Times** are `HH:MM` (24 hour). **Timestamps** are ISO 8601 in UTC, for example `2026-12-03T07:04:17.483Z`.
* **IDs** are UUIDs. **Inspection codes** look like `INS-K7M2-Q9XA` and are not case-sensitive.

## 2.2 Your API key

Send the key on every call, in either header:

```
Authorization: Bearer YOUR_API_KEY
x-api-key: YOUR_API_KEY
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

**URL:** `GET https://ops.triconna.com/api/v1/estates`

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

**URL:** `GET https://ops.triconna.com/api/v1/estates/{id}`

One estate, with the same fields.

## 3.3 `GET /api/v1/estates/{id}/layout`

**URL:** `GET https://ops.triconna.com/api/v1/estates/{id}/layout`

The plot map: the survey-plan picture and a marker for each plot.

```json
{ "data": { "estate_id": "1e8072ea-…", "image": null, "markers": [ ] } }
```

Each marker gives the plot, its position as percentages (`x`, `y`) of the picture, its status and size class. `image` is a file id for `GET /files/{id}`.

## 3.4 `GET /api/v1/files/{id}`

**URL:** `GET https://ops.triconna.com/api/v1/files/{id}`

Returns the picture or survey plan itself (the file's own content type). Only estate pictures and survey plans can be fetched this way. Cacheable for an hour.

## 3.5 `GET /api/v1/plots`

**URL:** `GET https://ops.triconna.com/api/v1/plots`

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

**URL:** `GET https://ops.triconna.com/api/v1/plots/{id}`

One plot, with the same fields and `survey_number`.

# 4. Inspections and the inspection code

An **inspection code** is the key that ties a visitor to an inspection. Tri-OP makes one for every booking and sends it to the person by SMS and email. A person who books two inspections has two codes.

## 4.1 `POST /api/v1/inspections` · `inspections:write`

**URL:** `POST https://ops.triconna.com/api/v1/inspections`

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

**URL:** `GET https://ops.triconna.com/api/v1/inspection-codes/{code}`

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

**URL:** `GET https://ops.triconna.com/api/v1/subscriptions/{id}`

The same answer, found by the form's unique id (what the checkout link carries) instead of by code.

## 4.4 `GET /api/v1/inspections` · `inspections:read`

**URL:** `GET https://ops.triconna.com/api/v1/inspections`

Filters: `status`, `estate_id`, `client_id`, `created_since` (a timestamp), `page`, `page_size`. Each row: `id`, `code`, `status`, `result`, `mode`, `source`, `scheduled_date`, `scheduled_time`, `estate_id`, `estate_name`, `client_id`, `lead_id`, `created_at`, `completed_at`.

# 5. People: clients, leads, tickets, realtors

## 5.1 `POST /api/v1/clients` · `clients:write`

**URL:** `POST https://ops.triconna.com/api/v1/clients`

The client form. Creates the client, or **updates** the one who already has this phone number.

**The response always carries the inspection code**, so the website can show it the moment the form is done:

1. If you send `inspection_code`, the client is tied to that inspection and the same code comes back.
2. If you do not, Tri-OP finds the inspection this person already booked (by phone number) and returns its code.
3. If they have none yet, send the `inspection` block (estate, optional plots, date, time) and Tri-OP books it now, makes the code and returns it.
4. If none of these applies, `inspection_code` is `null`: ask the person to book an inspection first.

The code is also texted and emailed to the person, and `code_sent` says whether that went into the queue. Sending the form again returns the same code and never books a second inspection.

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
| `inspection_code` | ties the client to that inspection. Optional: without it Tri-OP finds the person's inspection by phone number |
| `inspection` | `{ "estate_code" or "estate_id", "plot_ids", "preferred_date", "preferred_time", "mode", "notes" }`. Used only when the person has no inspection yet: Tri-OP books it and makes the code. Date defaults to today, time to 10:00 |
| `extra` | any other answers, kept with the record |

When the form is saved, Tri-OP adds these to `extra` itself (read them back in `form.extra` of the inspection-code lookup; do not send them): `plot_1_id`, `plot_1_number`, `plot_1_block`, `plot_1_size_sqm`, `plot_1_price_kobo` (and `plot_2_…` for each further chosen plot), `plots_total_kobo`, `plots_quantity`, `currency` (`NGN`), `referred` (`yes` or `no`, always present) and `referral_code` (only when referred). Prices are in kobo (divide by 100 for naira) and are the plot prices at the moment the form is saved. The plots are the ones sent as `plot_ids` when the inspection is booked (or in `inspection.plot_ids` on the client form); the lookup returns the same plots, with their current prices, in `chosen_plots`.

```json
{
  "data": {
    "id": "703ebda0-…",
    "created": true,
    "inspection_code": "INS-RBWX-Y6EM",
    "code_sent": true,
    "inspection": {
      "id": "625f07cf-…",
      "status": "scheduled",
      "estate": { "id": "3d5a0c1e-…", "code": "ACH", "name": "Achievers Court" },
      "scheduled_date": "2027-03-12",
      "scheduled_time": "10:00",
      "mode": "physical"
    },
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

**URL:** `POST https://ops.triconna.com/api/v1/clients/{id}/photo`

**URL:** `POST https://ops.triconna.com/api/v1/clients/{id}/identity-document`

Multipart form data with one field named `file`. The photo must be a PNG, JPG, GIF or WebP picture; the ID document may also be a PDF.

```
curl -X POST https://ops.triconna.com/api/v1/clients/703ebda0-…/photo -H "Authorization: Bearer YOUR_API_KEY" -F "file=@passport.jpg"
```

The answer is `{ "data": { "id": "…", "registration": { … } } }`, so you can see what is still missing.

## 5.3 `GET /api/v1/referral-codes/{code}` · `clients:write`

**URL:** `GET https://ops.triconna.com/api/v1/referral-codes/{code}`

Is a realtor's referral code valid? Call it as the person types, so a wrong code is caught before the form is sent.

```json
{ "is-valid": true, "data": { "code": "AB12CD", "valid": true } }
```

## 5.4 `GET /api/v1/clients` and `GET /api/v1/clients/{id}` · `clients:read`

**URL:** `GET https://ops.triconna.com/api/v1/clients`

**URL:** `GET https://ops.triconna.com/api/v1/clients/{id}`

Filters: `phone`, `q` (name or email), `page`, `page_size`. Each client: `id`, `name`, `phone`, `email`, `created_at` (the single client also has `address`).

## 5.5 `POST /api/v1/leads` · `leads:write`

**URL:** `POST https://ops.triconna.com/api/v1/leads`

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

**URL:** `POST https://ops.triconna.com/api/v1/tickets`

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

**URL:** `POST https://ops.triconna.com/api/v1/realtors/applications`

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

**URL:** `GET https://ops.triconna.com/api/v1/realtors`

Filters: `level` (`associate` or `maverick`), `stage`, `page`, `page_size`. Each realtor: `id`, `name`, `phone`, `email`, `stage`, `referral_code`, `tripay_realtor_ref`, `upline_id`, `created_at`.

# 6. Sales and purchases

## 6.1 `POST /api/v1/purchases` · `sales:write`

**URL:** `POST https://ops.triconna.com/api/v1/purchases`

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

**URL:** `GET https://ops.triconna.com/api/v1/sales`

**URL:** `GET https://ops.triconna.com/api/v1/sales/{id}`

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

**Address:** `POST https://ops.triconna.com/integrations/tripay/webhooks`  (this is Tri-OP's, so you can use it as written)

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
| `payment.confirmed` | `payment_id`, `sale_ref` **or** `purchase_ref` (your purchase `external_ref`, for a payment that covers several plots: shared across its sales in proportion to what each owes), `amount_kobo`, `receipt_ref?`, `confirmed_at?` | Marks it paid, allocates it to the oldest instalments first, updates the sale and plot, **posts it to the books**. Safe to send twice. `422` if it is more than the balance |
| `payment.rejected` | `payment_id`, `reason?` | Marks it rejected (a confirmed payment cannot be rejected: `409`) |
| `deposit.confirmed` | `reservation_id` | Stops a reservation from expiring |
| `commission.calculated` | `commission_id`, `sale_ref?`, `realtor_ref`, `amount_kobo` | Records the commission line |
| `commission.approved` | as above, plus `approved_by?` | Posts the commission payable, once |
| `realtor.registered` | `tripay_realtor_ref`, `name`, `phone`, `email?`, `referral_code?` (their own code), `referred_by_code?` | A realtor signed up in Tri-Pay (or an account was made for them). Tri-OP records them for onboarding (session, CBTs, documents, Form C). They are **not** an Associate yet: their code is not valid on client forms until Form C is approved here. Safe to repeat. |
| `associate.created` | `realtor_ref` (the Tri-OP realtor id Tri-OP sent), `tripay_realtor_ref`, `referral_code` | The realtor becomes an Associate; the referral code becomes valid on the client form |
| `realtor.stage_changed` | `tripay_realtor_ref`, `stage?` (`inducted`, `maverick`, `inactive`, `exited`), `level?` (1, 2 or 3); at least one | Mirrors stage and performance-level changes made in Tri-Pay |
| `ticket.created` | `ticket_ref`, `subject`, `description?`, `category?`, `sale_ref?`, `client_phone?`, `client_email?`, `client_name?` | Opens a support ticket linked to the client and sale |
| `realtor.lead_submitted` | `name`, `phone?`, `email?`, `realtor_ref`, `campaign?`, `property_interest?` | Creates a lead owned by that realtor, protected from conflicting claims |

`estate_ref` is **Tri-Pay's own reference for the estate** (shown as `tripay_estate_ref` in `GET /estates`). The estate code is accepted too.

**Answers:** `200 { "status": "processed", "type": "…" }`, `200 { "status": "duplicate" }`, `400` (wrong body or unknown `company_code`), `401` (bad signature or old timestamp), `404` (unknown estate), `409`/`422` (a rule, for example the payment is more than the balance).

# 9. Tri-OP sends events to Tri-Pay

*Only Tri-Pay uses this section.* Tri-OP delivers these from a queue, with retries.

**Address (Tri-Pay's own, which Tri-Pay gives to Triconna):** `POST https://<your Tri-Pay address>/v1/events`. Tri-Pay chooses it, so this is the one address in this document that Triconna does not know yet.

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

Tri-OP also calls Tri-Pay **while a person types a referral code**: `GET <the referral address Tri-Pay gives Triconna>?realtor-ref-code=<code>`, answered with `{ "is-valid": true }` or `{ "is-valid": false }`. If Tri-Pay cannot be reached, Tri-OP falls back to its own realtor list.

# 10. How it fits together

## 10.1 The website

1. **Show properties.** `GET /estates`, `/plots?status=available`, `/estates/{id}/layout`, `/files/{id}`. Keep them current by listening to `plot.status_changed` and `estate.prices_synced`.
2. **Enquiry.** `POST /tickets` (or `POST /leads`). Show the `ticket_no`.
3. **Book an inspection.** `POST /inspections`. The code is already on its way to the person by SMS and email; you may show it too.
4. **Client form.** As the person types a referral code, `GET /referral-codes/{code}`. On submit `POST /clients` (with the `inspection_code` if you have it, or the `inspection` block if they have not booked yet). **Show `data.inspection_code` from the response**: it is always there once the person has an inspection. Then `POST /clients/{id}/photo` and `/identity-document`.
5. **Realtor page.** `POST /realtors/applications`.
6. **Make payment.** Ask for the inspection code, then call `GET /inspection-codes/{code}` and **fill the form from the answer**, so the person only completes what is missing:

   | Form field | Comes from |
   |---|---|
   | Full name, phone, email | `data.person.name`, `.phone`, `.email` |
   | Address | `data.person.address` (clients) or `data.person.location` (leads) |
   | Title, gender, date of birth, marital status, nationality, state of origin, occupation, employer, alternate phone, next of kin | `data.person.profile.*` (empty until they have filled the client form once) |
   | Referral code | `data.referral.code` |
   | Estate and chosen plots | `data.estate`, `data.chosen_plots` |
   | Is the person allowed to pay yet? | `data.can_proceed_to_payment` (true once the inspection is completed) |

   Tri-OP returns the data; the website's form has to place it in the fields. ID numbers come back masked, so ask for them again. Then hand over to Tri-Pay.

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

# 13. Copy and paste: every call

Each line works as written once you replace `YOUR_API_KEY` (and the capitals such as `PLOT_ID` with a real id from an earlier answer). On Windows PowerShell use `curl.exe`. Every `POST` carries an `Idempotency-Key`; change it for each new submission.

**Check the key**

```
curl "https://ops.triconna.com/api/v1/me" -H "Authorization: Bearer YOUR_API_KEY"
```

**List estates**

```
curl "https://ops.triconna.com/api/v1/estates?page_size=25" -H "Authorization: Bearer YOUR_API_KEY"
```

**One estate**

```
curl "https://ops.triconna.com/api/v1/estates/ESTATE_ID" -H "Authorization: Bearer YOUR_API_KEY"
```

**The plot map of an estate**

```
curl "https://ops.triconna.com/api/v1/estates/ESTATE_ID/layout" -H "Authorization: Bearer YOUR_API_KEY"
```

**An estate picture or survey plan**

```
curl "https://ops.triconna.com/api/v1/files/FILE_ID" -H "Authorization: Bearer YOUR_API_KEY"
```

**Plots that are available**

```
curl "https://ops.triconna.com/api/v1/plots?status=available&page_size=50" -H "Authorization: Bearer YOUR_API_KEY"
```

**One plot**

```
curl "https://ops.triconna.com/api/v1/plots/PLOT_ID" -H "Authorization: Bearer YOUR_API_KEY"
```

**Book an inspection**

```
curl -X POST "https://ops.triconna.com/api/v1/inspections" -H "Authorization: Bearer YOUR_API_KEY" -H "Content-Type: application/json" -H "Idempotency-Key: my-unique-id-001" -d '{"name":"Ngozi Eze","phone":"08031234567","email":"ngozi@example.com","estate_code":"ACH","preferred_date":"2026-12-08","preferred_time":"10:00","mode":"physical"}'
```

**List inspections**

```
curl "https://ops.triconna.com/api/v1/inspections?status=completed" -H "Authorization: Bearer YOUR_API_KEY"
```

**Look up an inspection code**

```
curl "https://ops.triconna.com/api/v1/inspection-codes/INS-XXXX-XXXX" -H "Authorization: Bearer YOUR_API_KEY"
```

**Look up a form by its unique id**

```
curl "https://ops.triconna.com/api/v1/subscriptions/SUBSCRIPTION_ID" -H "Authorization: Bearer YOUR_API_KEY"
```

**Is a referral code valid**

```
curl "https://ops.triconna.com/api/v1/referral-codes/AB12CD" -H "Authorization: Bearer YOUR_API_KEY"
```

**Register a client (the client form)**

```
curl -X POST "https://ops.triconna.com/api/v1/clients" -H "Authorization: Bearer YOUR_API_KEY" -H "Content-Type: application/json" -H "Idempotency-Key: my-unique-id-001" -d '{"name":"Ngozi Eze","phone":"08031234567","email":"ngozi@example.com","address":"12 Admiralty Way, Lekki","gender":"female","date_of_birth":"1990-04-02","nin":"12345678901","inspection_code":"INS-XXXX-XXXX","terms_accepted":true,"signature_name":"Ngozi Eze","next_of_kin":{"name":"Chidi Eze","relationship":"Brother","phone":"08039876543"}}'
```

**Upload the passport photo**

```
curl -X POST "https://ops.triconna.com/api/v1/clients/CLIENT_ID/photo" -H "Authorization: Bearer YOUR_API_KEY" -F "file=@passport.jpg"
```

**Upload the ID document**

```
curl -X POST "https://ops.triconna.com/api/v1/clients/CLIENT_ID/identity-document" -H "Authorization: Bearer YOUR_API_KEY" -F "file=@id-card.pdf"
```

**List clients**

```
curl "https://ops.triconna.com/api/v1/clients?phone=08031234567" -H "Authorization: Bearer YOUR_API_KEY"
```

**One client**

```
curl "https://ops.triconna.com/api/v1/clients/CLIENT_ID" -H "Authorization: Bearer YOUR_API_KEY"
```

**Send a lead**

```
curl -X POST "https://ops.triconna.com/api/v1/leads" -H "Authorization: Bearer YOUR_API_KEY" -H "Content-Type: application/json" -H "Idempotency-Key: my-unique-id-001" -d '{"name":"Tola Bello","phone":"08051112222","email":"tola@example.com","property_interest":"Achievers Estate","ready_for_inspection":true}'
```

**Open a support ticket**

```
curl -X POST "https://ops.triconna.com/api/v1/tickets" -H "Authorization: Bearer YOUR_API_KEY" -H "Content-Type: application/json" -H "Idempotency-Key: my-unique-id-001" -d '{"subject":"Enquiry: payment plans","description":"Please send the 12 month plan.","requester_name":"Tola Bello","requester_phone":"08051112222","category":"enquiry"}'
```

**Send a realtor application**

```
curl -X POST "https://ops.triconna.com/api/v1/realtors/applications" -H "Authorization: Bearer YOUR_API_KEY" -H "Content-Type: application/json" -H "Idempotency-Key: my-unique-id-001" -d '{"name":"Femi Ade","phone":"08061112233","email":"femi@example.com","city_state":"Ikeja, Lagos","sales_experience":"2 years","referred_by":"AB12CD","terms_accepted":true}'
```

**List realtors**

```
curl "https://ops.triconna.com/api/v1/realtors?level=associate" -H "Authorization: Bearer YOUR_API_KEY"
```

**Create a purchase from an inspection code (Tri-Pay)**

```
curl -X POST "https://ops.triconna.com/api/v1/purchases" -H "Authorization: Bearer YOUR_API_KEY" -H "Content-Type: application/json" -H "Idempotency-Key: my-unique-id-001" -d '{"inspection_code":"INS-XXXX-XXXX","plots":[{"plot_id":"PLOT_ID"}],"plan_ref":"TP-ACH-12M","deposit_kobo":162000000,"external_ref":"TP-ORDER-77"}'
```

**List sales**

```
curl "https://ops.triconna.com/api/v1/sales?status=active" -H "Authorization: Bearer YOUR_API_KEY"
```

**One sale with its instalments and payments**

```
curl "https://ops.triconna.com/api/v1/sales/SALE_ID" -H "Authorization: Bearer YOUR_API_KEY"
```

**Tri-Pay: send a signed event** (the signature must be made from the exact body, so use the code in section 14 rather than curl).

# 14. Ready-made code

Copy the code you need. The same files are in the `api-examples` folder. The examples at the bottom of each file are commented out, so nothing is sent until you choose to. Put the key in the environment variable `TRIOP_API_KEY` (never in the code, a web page or a public repository). The address is already `https://ops.triconna.com`.

## 14.1 JavaScript (Node.js 18 or newer, no libraries): a Tri-OP client

```js
// Tri-OP client for Node.js 18 or newer (no libraries needed).
import { randomUUID } from 'node:crypto';
const BASE_URL = process.env.TRIOP_BASE_URL || 'https://ops.triconna.com';
const API_KEY  = process.env.TRIOP_API_KEY;            // the key Triconna gave you. Keep it on your server.

export async function triop(method, path, { query, body, idempotencyKey, file, fileName } = {}) {
  const url = new URL(BASE_URL + '/api/v1' + path);
  for (const [k, v] of Object.entries(query || {})) if (v !== undefined && v !== '') url.searchParams.set(k, v);
  const headers = { Authorization: `Bearer ${API_KEY}` };
  let payload;
  if (file) { payload = new FormData(); payload.append('file', new Blob([file]), fileName || 'file'); }
  else if (body) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
  if (method === 'POST' && !file) headers['Idempotency-Key'] = idempotencyKey || randomUUID();   // a retry with the same key never creates a second record
  const res = await fetch(url, { method, headers, body: payload });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw Object.assign(new Error(data?.message || res.statusText), { status: res.status, body: data });
  return data;
}

// ---- examples: remove the comment marks to try them ----
// const available = await triop('GET', '/plots', { query: { status: 'available', page_size: 5 } });
// console.log('plots:', available.data.map(p => `${p.estate_code} ${p.plot_number} ${p.status}`).join(', '));

// const booking = await triop('POST', '/inspections', { idempotencyKey: 'website-form-1001', body: {
//   name: 'Ada Obi', phone: '08035550101', email: 'ada@example.com', estate_code: available.data[0].estate_code,
//   preferred_date: new Date(Date.now() + 5 * 864e5).toISOString().slice(0, 10), preferred_time: '10:00', mode: 'physical' } });
// console.log('inspection code:', booking.data.inspection_code);

// const look = await triop('GET', '/inspection-codes/' + booking.data.inspection_code);
// console.log('can pay yet?', look.data.can_proceed_to_payment);
```

## 14.2 Python 3 (`pip install requests`): a Tri-OP client

```python
# Tri-OP client for Python 3 (pip install requests). Keep the key on your server.
import os, uuid, requests

BASE_URL = os.environ.get("TRIOP_BASE_URL", "https://ops.triconna.com")
API_KEY = os.environ["TRIOP_API_KEY"]          # the key Triconna gave you

def triop(method, path, query=None, body=None, idempotency_key=None, files=None):
    headers = {"Authorization": "Bearer " + API_KEY}
    if method == "POST" and not files:
        headers["Idempotency-Key"] = idempotency_key or str(uuid.uuid4())   # a retry with the same key never creates a second record
    r = requests.request(method, BASE_URL + "/api/v1" + path, params=query, json=body, files=files, headers=headers, timeout=30)
    data = r.json() if r.content else None
    if not r.ok:
        raise RuntimeError(f"Tri-OP answered {r.status_code}: {data and data.get('message')}")
    return data

# ---- examples: remove the comment marks to try them ----
# estates = triop("GET", "/estates", query={"page_size": 3})
# print("estates:", [e["name"] for e in estates["data"]])

# lead = triop("POST", "/leads", idempotency_key="website-lead-5521",
#              body={"name": "Tola Bello", "phone": "08051112222", "email": "tola@example.com", "ready_for_inspection": True})
# print("lead id:", lead["data"]["id"])

# ticket = triop("POST", "/tickets", body={"subject": "Enquiry: payment plans", "requester_name": "Tola Bello",
#                "requester_phone": "08051112222", "category": "enquiry", "description": "Please send the 12 month plan."})
# print("reference to show the person:", ticket["data"]["ticket_no"])
```

## 14.3 PHP 7.4 or newer (curl extension): a Tri-OP client

```php
<?php
// Tri-OP client for PHP 7.4 or newer (needs the curl extension). Keep the key on your server.
const BASE_URL = 'https://ops.triconna.com';
function triop(string $method, string $path, array $query = [], ?array $body = null, ?string $idempotencyKey = null, ?string $filePath = null): array {
    $apiKey = getenv('TRIOP_API_KEY');                       // the key Triconna gave you
    $base = getenv('TRIOP_BASE_URL') ?: BASE_URL;
    $url = $base . '/api/v1' . $path . ($query ? '?' . http_build_query($query) : '');
    $headers = ['Authorization: Bearer ' . $apiKey];
    $ch = curl_init($url);
    curl_setopt_array($ch, [CURLOPT_RETURNTRANSFER => true, CURLOPT_CUSTOMREQUEST => $method, CURLOPT_TIMEOUT => 30]);
    if ($filePath) {
        curl_setopt($ch, CURLOPT_POSTFIELDS, ['file' => new CURLFile($filePath)]);
    } elseif ($body !== null) {
        $headers[] = 'Content-Type: application/json';
        curl_setopt($ch, CURLOPT_POSTFIELDS, json_encode($body));
    }
    if ($method === 'POST' && !$filePath) $headers[] = 'Idempotency-Key: ' . ($idempotencyKey ?: bin2hex(random_bytes(16)));   // a retry with the same key never creates a second record
    curl_setopt($ch, CURLOPT_HTTPHEADER, $headers);
    $raw = curl_exec($ch); $status = curl_getinfo($ch, CURLINFO_RESPONSE_CODE); curl_close($ch);
    $data = json_decode($raw, true);
    if ($status >= 400) throw new RuntimeException("Tri-OP answered $status: " . ($data['message'] ?? ''));
    return $data;
}

// ---- examples: remove the comment marks to try them ----
// $plots = triop('GET', '/plots', ['status' => 'available', 'page_size' => 3]);
// foreach ($plots['data'] as $p) echo $p['estate_code'], ' ', $p['plot_number'], ' ', $p['status'], "\n";
// $lead = triop('POST', '/leads', [], ['name' => 'Tola Bello', 'phone' => '08051112222', 'ready_for_inspection' => true], 'website-lead-5522');
// echo 'lead id: ', $lead['data']['id'], "\n";
```

## 14.4 Tri-Pay: send a signed event to Tri-OP

Set `TRIPAY_WEBHOOK_SECRET` to the shared secret Triconna gives you. Sign **the exact text you send**. Use a new `event_id` for each new event and the **same** one when you send the same event again.

**Node.js**

```js
// Tri-Pay: send a signed event to Tri-OP (Node.js 18 or newer).
import { createHmac, randomUUID } from 'node:crypto';
const TRIOP = process.env.TRIOP_BASE_URL || 'https://ops.triconna.com';
const SECRET = process.env.TRIPAY_WEBHOOK_SECRET;       // the shared secret Triconna gave you

export async function sendEvent(type, data, eventId = randomUUID()) {
  const body = JSON.stringify({ event_id: eventId, type, company_code: 'TRC', data });   // sign exactly these bytes
  const ts = String(Math.floor(Date.now() / 1000));
  const signature = createHmac('sha256', SECRET).update(`${ts}.${body}`).digest('hex');
  const res = await fetch(TRIOP + '/integrations/tripay/webhooks', {
    method: 'POST', body,
    headers: { 'Content-Type': 'application/json', 'x-tripay-timestamp': ts, 'x-tripay-signature': signature },
  });
  const answer = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Tri-OP answered ${res.status}: ${answer.message}`);   // not 2xx: send it again later with the same eventId
  return answer;                                         // { status: 'processed' | 'duplicate', type }
}

// ---- example (remove the comment marks to try it): the price list of an estate ----
// const first = await sendEvent('estate.prices.synced', { estate_ref: 'TP-EST-ACH', prices: [{ size_sqm: 450, price_kobo: 405000000 }, { size_sqm: 500, price_kobo: 450000000 }] }, 'price-sync-1');
// console.log(first);
// console.log(await sendEvent('estate.prices.synced', { estate_ref: 'TP-EST-ACH', prices: [{ size_sqm: 450, price_kobo: 405000000 }] }, 'price-sync-1'));   // same event id: answered as a duplicate
```

**Python**

```python
# Tri-Pay: send a signed event to Tri-OP (Python 3, pip install requests).
import hashlib, hmac, json, os, time, uuid, requests
TRIOP = os.environ.get("TRIOP_BASE_URL", "https://ops.triconna.com")
SECRET = os.environ["TRIPAY_WEBHOOK_SECRET"].encode()      # the shared secret Triconna gave you

def send_event(type_, data, event_id=None):
    body = json.dumps({"event_id": event_id or str(uuid.uuid4()), "type": type_, "company_code": "TRC", "data": data}, separators=(",", ":"))
    ts = str(int(time.time()))
    sig = hmac.new(SECRET, f"{ts}.{body}".encode(), hashlib.sha256).hexdigest()      # sign exactly these bytes
    r = requests.post(TRIOP + "/integrations/tripay/webhooks", data=body.encode(),
                      headers={"Content-Type": "application/json", "x-tripay-timestamp": ts, "x-tripay-signature": sig}, timeout=30)
    if not r.ok: raise RuntimeError(f"Tri-OP answered {r.status_code}: {r.json().get('message')}")   # not 2xx: send again later with the same event id
    return r.json()

# ---- example: remove the # marks to try it ----
# print(send_event("estate.prices.synced", {"estate_ref": "TP-EST-ACH", "prices": [{"size_sqm": 450, "price_kobo": 405000000}]}, "price-sync-1"))
```

**PHP**

```php
<?php
// Tri-Pay: send a signed event to Tri-OP (PHP 7.4 or newer, curl extension).
function send_event(string $type, array $data, ?string $eventId = null): array {
    $triop = getenv('TRIOP_BASE_URL') ?: 'https://ops.triconna.com';
    $secret = getenv('TRIPAY_WEBHOOK_SECRET');                 // the shared secret Triconna gave you
    $body = json_encode(['event_id' => $eventId ?: bin2hex(random_bytes(16)), 'type' => $type, 'company_code' => 'TRC', 'data' => $data]);
    $ts = (string) time();
    $sig = hash_hmac('sha256', $ts . '.' . $body, $secret);   // sign exactly these bytes
    $ch = curl_init($triop . '/integrations/tripay/webhooks');
    curl_setopt_array($ch, [CURLOPT_POST => true, CURLOPT_POSTFIELDS => $body, CURLOPT_RETURNTRANSFER => true, CURLOPT_TIMEOUT => 30,
        CURLOPT_HTTPHEADER => ['Content-Type: application/json', 'x-tripay-timestamp: ' . $ts, 'x-tripay-signature: ' . $sig]]);
    $raw = curl_exec($ch); $status = curl_getinfo($ch, CURLINFO_RESPONSE_CODE); curl_close($ch);
    $answer = json_decode($raw, true);
    if ($status >= 300) throw new RuntimeException("Tri-OP answered $status: " . ($answer['message'] ?? ''));   // not 2xx: send again later with the same event id
    return $answer;
}
// ---- example: remove the // marks to try it ----
// print_r(send_event('estate.prices.synced', ['estate_ref' => 'TP-EST-ACH', 'prices' => [['size_sqm' => 450, 'price_kobo' => 405000000]]], 'price-sync-1'));
```

Answers: `{ "status": "processed" }` the first time, `{ "status": "duplicate" }` if the same `event_id` was already received. Anything that is not `2xx` means send it again later with the same `event_id`.
