---
title: "Tri-OP and Tri-Pay: Integration Reference"
subtitle: "Answers to the Tri-Pay developer's questions · Triconna Real Estate"
---

# 0. How the two systems talk

There are **three channels**. Each has one job.

| Channel | Direction | Used for |
|---|---|---|
| **A. Tri-Pay webhook** | Tri-Pay → Tri-OP | `POST https://ops.triconna.com/integrations/tripay/webhooks`. Realtor events and payment events. |
| **B. Tri-OP event delivery** | Tri-OP → Tri-Pay | `POST <Tri-Pay address>/v1/events`. Used for `realtor.registered`, `realtor.inducted` (and `sale.created`, tickets, reminders). |
| **C. Tri-OP API and client webhook** | Tri-Pay → Tri-OP (read/write) and Tri-OP → Tri-Pay (`client.created`, `client.updated`) | `https://ops.triconna.com/api/v1`. |

All money is a whole number of **kobo**. Dates are `YYYY-MM-DD`. Times are ISO 8601 in UTC.

**What is needed to go live.** The client and payment path needs only: the credentials (section 1), the referral check (section 6), `GET /subscriptions/{id}` (section 4), `POST /purchases` and `payment.confirmed` (section 7). The realtor events (section 2) are needed only for realtors who are created or change level inside Tri-Pay.

# 1. Credentials

Triconna creates these in Tri-OP (Admin Console → Integrations) and sends them to you through a private channel. They are never put in a document.

| You receive | Where it is used |
|---|---|
| **API key** (`triop_live_…`) | `Authorization: Bearer <key>` on every `/api/v1` call. Scopes: `inspections:read`, `clients:read`, and for section 7 also `sales:write`, `inventory:read` (and `sales:read`, `realtors:read` if you want them). |
| **Company code** | Put it in every event you send as `company_code`. |
| **Webhook secret** | Signs your events (section 2) and verifies ours (section 3). |

You send Triconna: the **referral check address**, **your API key** (sent back to you as `Authorization: Bearer` on our calls), your **event address** (`<address>/v1/events`) and the **checkout address**.

# 2. Events from Tri-Pay to Tri-OP (channel A)

## 2.1 Sending an event

```
POST https://ops.triconna.com/integrations/tripay/webhooks
Content-Type: application/json
x-tripay-timestamp: 1766313600
x-tripay-signature: <hex HMAC-SHA256 of "<timestamp>.<exact body text>" with the webhook secret>
```

```json
{ "event_id": "UNIQUE-PER-EVENT", "type": "realtor.registered", "company_code": "TRC", "data": { } }
```

Sign the **exact text** you send. Node:

```js
const ts = String(Math.floor(Date.now() / 1000));
const body = JSON.stringify(event);
const sig = require('crypto').createHmac('sha256', SECRET).update(ts + '.' + body).digest('hex');
```

Python:

```python
import hmac, hashlib, time, json
ts = str(int(time.time())); body = json.dumps(event)
sig = hmac.new(SECRET.encode(), (ts + '.' + body).encode(), hashlib.sha256).hexdigest()
```

**Answers**

| Status | Body | Meaning |
|---|---|---|
| `200` | `{"status":"processed","type":"realtor.registered"}` | Done. |
| `200` | `{"status":"duplicate","type":"…"}` | Same `event_id` already processed. Nothing changed. Treat as success. |
| `400` | `{"statusCode":400,"message":"…","error":"Bad Request"}` | A required field is missing or wrong, the `company_code` is unknown, or the `type` is not supported. Fix it; do not retry unchanged. |
| `401` | `{"statusCode":401,"message":"Bad signature"}` | Missing headers, bad signature, or a timestamp more than 5 minutes old. |
| `404` | `{"statusCode":404,"message":"Unknown Tri-Pay realtor …"}` | We do not know that realtor yet. Send `realtor.registered` first, then retry. |
| `409` / `422` | same shape | A business rule stopped it (for example a payment larger than the balance). The message says which. |
| `5xx` | | Our fault. Retry. |

**Acknowledgement and retries.** Any `2xx` means "received". Anything else means "retry". Retry with the **same `event_id`**: an event that failed is processed again, an event that succeeded answers `duplicate`. Suggested retry: 10 s, 30 s, 2 min, 10 min, 1 hour, then daily for 3 days. Events are independent, but send them in order for one realtor.

## 2.2 `realtor.registered` — a realtor signed up in Tri-Pay

| Field | | |
|---|---|---|
| `tripay_realtor_ref` | required | Your ID for the realtor. |
| `name` | required for a realtor we have not met | |
| `phone` | required for a realtor we have not met | Nigerian format; we normalise it. |
| `email` | optional | |
| `referral_code` | optional | Their own code. Kept, but **not valid on client forms until they are inducted**. |
| `referred_by_code` | optional | The code of whoever referred them. |

```json
{ "event_id": "evt-1001", "type": "realtor.registered", "company_code": "TRC",
  "data": { "tripay_realtor_ref": "TP-88", "name": "Ada Obi", "phone": "08012345678", "email": "ada@mail.com",
            "referral_code": "ADA88", "referred_by_code": "TARP100" } }
```

Result: `200 {"status":"processed","type":"realtor.registered"}`. The realtor is recorded for onboarding in Tri-OP (physical session, three CBTs, documents, Form C). Sending the same realtor again (same `tripay_realtor_ref` or phone) records them once.

## 2.3 `associate.created` — Tri-Pay created the Associate account

You send it after we send `realtor.inducted` (section 3.2).

| Field | | |
|---|---|---|
| `tripay_realtor_ref` | required | |
| `realtor_ref` | optional | The Tri-OP realtor ID we sent in `realtor.registered` or `realtor.inducted`. When you confirm a realtor we told you about (section 3.1), send it, so we link the same person. |
| `referral_code` | required | Their code. It becomes valid on the subscription form. |
| `name`, `phone`, `email` | optional | Only used if Tri-OP has never seen this person. They are then recorded for onboarding, not made an Associate. |
| `level` | optional | 1, 2 or 3. See 2.4. |

```json
{ "event_id": "evt-1002", "type": "associate.created", "company_code": "TRC",
  "data": { "realtor_ref": "0f6c…", "tripay_realtor_ref": "TP-88", "referral_code": "ADA88" } }
```

Result: `200 processed`. Safe to repeat. If you send it before Triconna has approved the realtor (no Form C yet), Tri-OP keeps the link and the code, and the realtor becomes an Associate only when Form C is approved.

## 2.4 `realtor.stage_changed` — level, inactive, exited

Tri-Pay works out levels from sales; Tri-OP only records what you tell it. Send the event whenever something changes. Send `stage`, `level`, or both.

| Field | | |
|---|---|---|
| `tripay_realtor_ref` | required | |
| `stage` | optional | `inducted` (Associate), `maverick`, `inactive`, `exited`. |
| `level` | optional | The performance level: `1`, `2` or `3` (number). |

At least one of `stage` and `level` is required.

```json
{ "event_id": "evt-1003", "type": "realtor.stage_changed", "company_code": "TRC",
  "data": { "tripay_realtor_ref": "TP-88", "level": 2 } }
```

```json
{ "event_id": "evt-1004", "type": "realtor.stage_changed", "company_code": "TRC",
  "data": { "tripay_realtor_ref": "TP-88", "stage": "inactive" } }
```

```json
{ "event_id": "evt-1005", "type": "realtor.stage_changed", "company_code": "TRC",
  "data": { "tripay_realtor_ref": "TP-88", "stage": "exited" } }
```

Result: `200 {"status":"processed","type":"realtor.stage_changed"}`. Errors: `400` for another stage value, a level that is not 1, 2 or 3, or neither field; `404` for an unknown realtor. When a realtor goes `inactive`, Tri-OP remembers the stage before, so bringing them back with `stage: "inducted"` or `"maverick"` restores them.

# 3. Events from Tri-OP to Tri-Pay

## 3.1 `realtor.registered` (channel B)

Sent the moment a realtor is **created in Tri-OP** (walk-in, website form, referral link, staff). Create the same person in Tri-Pay as a pending realtor (no Associate account, no referral code), keep `realtor_ref`, then confirm with your own ID: answer `200 {"tripay_realtor_ref":"TP-88"}`, or send Tri-OP a `realtor.registered` event (section 2.2) carrying both `realtor_ref` and `tripay_realtor_ref`. Tri-OP will not send `realtor.inducted` for the realtor until you have confirmed. Realtors that came from Tri-Pay are never sent back. The full payload, the complete flow and a checklist are in **Tri-Pay-Receiving-Realtors**.

```json
{ "topic": "realtor.registered",
  "payload": { "realtor_ref": "0f6c…", "name": "Ada Obi", "phone": "+2348012345678", "email": "ada@mail.com", "how_heard": "Instagram",
               "source": "referral", "onboarding_batch": null, "address": null, "upline_ref": "TP-12", "upline_referral_code": "TARP100",
               "created_in": "tri-op", "registered_at": "2026-12-23T09:30:00.000Z" } }
```

## 3.2 `realtor.inducted` (channel B)

Sent when the realtor has finished onboarding and Triconna approves Form C. For a realtor **created in Tri-OP** this is a notice: Tri-OP has already inducted them and made their referral code (`referral_code`, `created_in: "tri-op"`, `inducted: true`). Create the Associate account with **that code** and, if you like, answer with `associate.created` (if the code you send differs, Tri-OP keeps its own and only links your ID). For a realtor created in Tri-Pay there is no `referral_code`: you create the account and the code, then answer with `associate.created`.

```
POST <your address>/v1/events
Content-Type: application/json
idempotency-key: realtor.inducted:<tri-op realtor id>
x-triop-timestamp: 1766313600
x-triop-signature: <hex HMAC-SHA256 of "<timestamp>.<exact body text>" with the webhook secret>
Authorization: Bearer <your API key>
```

```json
{ "topic": "realtor.inducted",
  "payload": { "realtor_ref": "0f6c…", "tripay_realtor_ref": "TP-88", "name": "Ada Obi", "phone": "+2348012345678", "email": "ada@mail.com",
               "source": "referral", "upline_ref": "TP-12", "upline_referral_code": "TARP100",
               "referral_code": "AO482915", "created_in": "tri-op", "inducted": true,
               "referral_earner": { "type": "realtor", "realtor_ref": "7a1b…" } } }
```

`tripay_realtor_ref` is the ID you confirmed in section 3.1 (or that you sent in `realtor.registered`). `upline_*` are `null` when there is no upline.

**Verify:** compute the signature as in 2.1 with the same secret, compare in constant time, reject a timestamp older than 5 minutes. **Acknowledge** with any `2xx`. Anything else (or no answer) is retried after 10 s, 20 s, 40 s and so on, up to one hour apart, **8 tries** in all. Use `idempotency-key` to ignore repeats.

## 3.3 `client.created` and `client.updated` (channel C)

These two do not use `/v1/events`. Triconna adds **one webhook** in Tri-Pay's name in Tri-OP (Admin Console → Integrations → Webhooks) with your `https://` address and the events `client.created` and `client.updated`. Tri-OP shows the signing secret for that webhook once; it is not the same secret as in section 1.

```
POST https://<your address>
Content-Type: application/json
X-TriOP-Event: client.created
X-TriOP-Delivery: 5f0c…
X-TriOP-Timestamp: 1766313600
X-TriOP-Signature: <hex HMAC-SHA256 of "<timestamp>.<raw body>" with that webhook's secret>
```

```json
{ "id": "9b3e…", "type": "client.created", "created_at": "2026-12-21T09:30:00.000Z",
  "company": { "id": "…", "code": "TRC" },
  "data": { "entity": "client", "id": "c1d2…", "action": "client.created",
            "current": { "id": "c1d2…", "name": "Chioma Web", "phone": "+2348031112222", "email": "chioma@mail.com", "created_at": "2026-12-21T09:30:00.000Z" } } }
```

`client.updated` has the same shape. The event is small on purpose: it tells you **which client changed**. Read the full record with `GET /api/v1/clients/{id}` (section 4). `data.id` is the `client_id`.

**Acknowledge** with any `2xx` within 10 seconds (do the work afterwards). Failures are retried after 10 s, 20 s, 40 s … up to an hour, **8 tries**, then the delivery is marked failed and can be sent again from the Admin Console. Delivery is "at least once": ignore a repeated `id`. Addresses must be public `https://`.

# 4. Customer identification

Yes. **One person is one `client_id`, for good.** It is created when the subscription form is first submitted and never changes. Use it to link every purchase of the same customer.

`GET /api/v1/subscriptions/{SUBSCRIPTION_ID}` returns `data.client_id` at the top level, and `data.person.id` carries the **same value** when `data.person.type` is `"client"`. Use `client_id`.

If `data.person.type` is `"lead"`, the person has not completed the form yet: `client_id` is `null` and `person.id` is a lead ID. Do not store that one. Wait until the form is completed.

Read the client any time: `GET /api/v1/clients/{client_id}`; list: `GET /api/v1/clients?page=1&page_size=50&created_after=2026-12-01T00:00:00Z`.

# 5. Referral information

`GET /api/v1/subscriptions/{id}` returns `data.referral` for a client who entered a valid referral code, and `null` when none was entered.

```json
"referral": { "code": "TARP100", "realtor_id": "0f6c…", "tripay_realtor_ref": "TP-88", "realtor_name": "Ada Obi" }
```

| Field | |
|---|---|
| `code` | The code the customer entered (as you issued it). |
| `tripay_realtor_ref` | **Your ID** for the realtor, as you sent it in `realtor.registered` or `associate.created`. Use this to attach the purchase to the realtor. `null` only if you never sent it. |
| `realtor_id` | Tri-OP's ID for the same realtor. |
| `realtor_name` | |

The full response also holds `subscription_id`, `client_id`, `checkout_url`, `person`, `form` (terms, signature, extra), `chosen_plots` (each with `price_kobo`), `registration` and `history`. The sample above is the structure; a live example is created in the first test registration once the referral check (section 6) is connected.

# 6. Referral validation: who calls whom, and where the key lives

Tri-OP's **server** calls Tri-Pay's referral check. It is never made from a browser, so the API key stays on the server.

1. The customer submits the website form. The site's own gateway sends it to Tri-OP (`POST /api/v1/clients`).
2. Tri-OP's server calls `GET <your referral address>?realtor-ref-code=CODE` with `Authorization: Bearer <your API key>`.
3. You answer `{ "is-valid": true }` or `{ "is-valid": false }` (we also accept `is_valid` or `valid`).
4. A code that is not valid is refused (`400`, field `referral_code`) and nothing is saved.

The key is stored encrypted in Tri-OP and is never returned by any Tri-OP screen or API. A timeout is 5 seconds; if your check cannot be reached or answers in another shape, Tri-OP falls back to its own list of inducted realtors (kept by `associate.created` and `realtor.stage_changed`).

# 7. Payments and plot availability

Tri-OP holds the plot inventory. Tri-Pay holds the money. They stay in step like this.

| Step | Who | What |
|---|---|---|
| 1 | Tri-Pay | The customer chooses plots and a plan. Call `POST /api/v1/purchases` (scope `sales:write`) with `inspection_code`, `plots[{plot_id, plan_ref}]`, `deposit_kobo`, `realtor_ref` and your own `external_ref`. Send an `Idempotency-Key` header. |
| 2 | Tri-OP | Creates one sale per plot and **takes each plot off the market** (status `allocated`). Answers `201` with `sales[{sale_id, sale_no, plot_id, price_kobo, …}]`. All or nothing: if one plot is taken, nothing is created (`409`/`422`). |
| 3 | Tri-Pay | Each payment: send `payment.confirmed` (channel A) with `sale_ref` = the `sale_no` returned in step 2 (or your `external_ref`). |
| 4 | Tri-OP | Allocates the payment to the instalments. When the balance reaches zero it moves the plot to `paid` (fully paid) and posts the accounting. |

```json
{ "event_id": "evt-2001", "type": "payment.confirmed", "company_code": "TRC",
  "data": { "payment_id": "PAY-5521", "sale_ref": "SAL-2027-00123", "amount_kobo": 150000000, "receipt_ref": "TP-RCT-9001", "confirmed_at": "2026-12-21T10:05:00Z" } }
```

Answers: `200 processed`; `200 duplicate` for a repeat; `404` unknown `sale_ref`; `422` if the amount is larger than the outstanding balance. `payment.pending` (`payment_id`, `sale_ref`, `amount_kobo`) and `payment.rejected` (`payment_id`, `reason`) are optional.

**A sale started by staff in Tri-OP.** When staff finish a client's subscription form and choose the plots, Tri-OP holds those plots for the client, saves the form as a subscription (its own `id`, an inspection code, the estate and the chosen plots) and opens Tri-Pay's checkout at `<checkout address>?id=<subscription id>`. This is the same hand-off as a website customer. Tri-Pay reads `GET /api/v1/subscriptions/{id}` (client, referral, chosen plots), the client picks the instalment plan, and Tri-Pay saves the sale by calling `POST /api/v1/purchases` (steps 1 and 2 above) with the subscription's `inspection_code`. Tri-OP then creates the sales, marks the lead as won, and payments carry on as in steps 3 and 4. Nothing needs to change on Tri-Pay's side for this: it is the checkout and purchase calls it already makes.

**Initial deposit.** Each estate has an **initial deposit percentage** set in Tri-OP (for example 20% or 30%). Every buyer of that estate pays it first; the installment plan spreads the rest. Nobody chooses it on the sale form or at checkout. `GET /subscriptions/{id}` carries it for every subscription, website or staff-started: `data.initial_deposit` = `{ "pct": 25, "kobo": 105000000, "total_kobo": 420000000, "balance_kobo": 315000000 }`, the same two numbers in `data.form.extra` as `initial_deposit_pct` and `initial_deposit_kobo`, and `data.estate.initial_deposit_pct`. It is `null` when the estate has none set. Tri-Pay's checkout should take `initial_deposit.kobo` as the first payment, then offer installment plans for `balance_kobo`. When Tri-Pay saves the sale (`POST /purchases`), Tri-OP builds each sale's schedule with the estate's percentage in place of the plan's own and spreads the rest over the plan's months. Tri-Pay does not need to send `deposit_kobo`.

**Inspection first.** Tri-OP only opens the checkout for a sale started by staff when the client has inspected the estate: staff enter the inspection code, or the client has already inspected that estate on an earlier purchase. A returning client gets a **new inspection code for each new purchase** (a new subscription id), created automatically, so Tri-Pay always receives a completed inspection and a code that is used once. Nothing changes for Tri-Pay: it reads `GET /subscriptions/{id}` and calls `POST /purchases` with that code.

**Interest and the final price.** The subscription carries the list price. Interest for 6 or 12 months belongs to Tri-Pay's plans, so Tri-Pay sends it with the purchase, per plot: `months`, `interest_pct`, `price_kobo` (the total with interest) and optionally its own `installments[]`. Tri-OP records the price as sent (checked against the list price and the interest), builds the schedule with the estate's deposit (a share of the list price) first and the rest spread over the months, or uses Tri-Pay's own instalments when they add up to the price. The full description, with an example, is in **Tri-Pay-Checkout-Changes**, section 4.

**Reserved versus sold.** In Tri-OP a plot is off the market from step 2, as soon as the purchase is created, so nobody else can buy it while the first instalment is pending. It becomes fully paid at step 4. If you want a plot to stay free until the first instalment is confirmed, call `POST /purchases` only at that moment.

**Reading availability.** `GET /api/v1/plots?estate_id=…&status=available` (scope `inventory:read`), or `GET /api/v1/plots/{id}`. To be told instead of asking, add a webhook for `plot.status_changed` (same shape as 3.2, `data.current.status`).

**Not automatic yet.** A purchase that is created and never paid, a cancelled purchase and a plot transfer are done by Triconna staff in Tri-Pay and Tri-OP together. Events for these are not part of this version.

# 8. Quick reference

| You need to | Call |
|---|---|
| Get everything about a form submission | `GET /api/v1/subscriptions/{id}` |
| Read one client / list clients | `GET /api/v1/clients/{client_id}` · `GET /api/v1/clients?created_after=…` |
| Check a referral code (Tri-OP → you) | `GET <your address>?realtor-ref-code=CODE` → `{"is-valid":true}` |
| Create the sales | `POST /api/v1/purchases` |
| Confirm a payment | channel A, `payment.confirmed` |
| Tell us about a new realtor | channel A, `realtor.registered` |
| Tell us a realtor is now an Associate | channel A, `associate.created` |
| Tell us a level, inactive or exited change | channel A, `realtor.stage_changed` |
| Be told a realtor is approved | we send `realtor.inducted` to `<your address>/v1/events` |
| Be told a client is added or changed | webhook `client.created` / `client.updated` |
