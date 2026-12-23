# What Tri-OP needs to read from Tri-Pay

**For the Tri-Pay developer.** Today Tri-Pay only *pushes* events to Tri-OP. If an event is missed, or a payment is started and never finished, Tri-OP never knows. Tri-OP now reads from Tri-Pay's API with the API key it already has, on a schedule (every 10 minutes) and on demand. To do that, Tri-Pay needs to offer the read-only lists below. If any of them already exist, just tell us the address.

## 1. Rules for every list

| | |
|---|---|
| **Method and key** | `GET`, with `Authorization: Bearer <the API key Triconna gave Tri-OP>`. Read only: Tri-OP never changes anything through these. |
| **Address** | Under one prefix of your choice, for example `/api/v1/payments`. Tri-OP tries `/api/…`, `/api/v1/…` and `/v1/…`, or tell us the exact addresses. |
| **Answer** | JSON: `{ "data": [ … ], "next": "<address of the next page or null>" }`. A bare array is also fine. |
| **Paging** | `?page=1&page_size=100` (up to 100), or follow `next`. |
| **Only what changed** | `?updated_since=2026-12-20T00:00:00Z` returns records created or changed since then, so Tri-OP does not re-read everything. |
| **Amounts** | Integer **kobo** in fields ending `_kobo`. Never a decimal naira number. |
| **Times** | ISO 8601 in UTC, for example `2026-12-21T10:05:00Z`. |
| **IDs** | Stable and unique. Tri-OP keeps them to avoid duplicates. |
| **Errors** | `401` for a bad key, `403` for a key without permission to read that list, `429` if called too often. Never `200` with an error inside. |

## 2. The lists, most important first

### A. Payments (must have) `GET /payments`

Every payment, including ones **started and not yet paid**. This is how Tri-OP shows "Awaiting payment".

Filters: `status`, `updated_since`, `sale_ref`, `purchase_id`.

| Field | Meaning |
|---|---|
| `id` | Tri-Pay's payment ID. |
| `purchase_id`, `subscription_id` | Which purchase and which checkout form. |
| `sale_ref` | Tri-OP's sale number (`SAL-…`) or your `external_ref`, so Tri-OP can match its sale. |
| `client_id` | Tri-OP's client ID. |
| `amount_kobo` | The amount. |
| `status` | **Use exactly one of the values in section 3.** |
| `method` | `card`, `bank_transfer`, `ussd`, `cash`… |
| `instalment_no` | `0` for the initial deposit, then `1…n`. |
| `receipt_ref` | Your receipt number, when paid. |
| `created_at`, `paid_at` | When it was started and when it was paid. |
| `failure_reason` | Why it failed, when it did. |

### B. Purchases (must have) `GET /purchases` and `GET /purchases/{id}`

Every purchase the client saved at checkout, with what is paid and what is owed.

| Field | Meaning |
|---|---|
| `id`, `external_ref` | Tri-Pay's ID and the reference sent to `POST /purchases`. |
| `subscription_id`, `inspection_code`, `client_id` | The checkout form it came from. |
| `realtor_ref` | Your realtor ID, or `null`. |
| `status` | `awaiting_deposit`, `in_progress`, `completed`, `cancelled`. |
| `plots[]` | Per plot: `plot_id`, `sale_ref`, `plan_ref`, `months`, `interest_pct`, `list_price_kobo`, `price_kobo` (with interest). |
| `initial_deposit` | `{ "pct": 20, "kobo": 48000000, "paid": true }`. |
| `total_kobo`, `paid_kobo`, `balance_kobo` | Money totals. |
| `next_due_date`, `overdue_kobo` | What is due next and what is late. |
| `created_at`, `updated_at` | |

### C. Instalment schedule (must have) `GET /purchases/{id}/instalments`

| Field | Meaning |
|---|---|
| `no`, `due_date`, `amount_kobo`, `paid_kobo` | The line and how much of it is paid. |
| `status` | `upcoming`, `due`, `overdue`, `paid`, `part_paid`. |
| `paid_at`, `payment_id` | When and by which payment. |

### D. Checkouts started and not finished (should have) `GET /checkouts`

Clients who opened the checkout but did not save a purchase. Lets sales staff follow them up.

Fields: `subscription_id`, `client_id`, `opened_at`, `last_step` (`opened`, `plan_chosen`, `deposit_started`), `status` (`open`, `abandoned`, `completed`), `purchase_id`.

### E. Commissions (should have) `GET /commissions`

`id`, `realtor_ref`, `sale_ref`, `purchase_id`, `amount_kobo`, `rate_pct`, `status` (`calculated`, `approved`, `paid`, `reversed`), `calculated_at`, `approved_at`, `paid_at`.

### F. Realtors / Associates (should have) `GET /realtors`

`tripay_realtor_ref`, `realtor_ref` (Tri-OP's ID, when known), `name`, `phone`, `email`, `referral_code`, `stage` (`inducted`, `maverick`, `inactive`, `exited`), `level` (1 to 3), `upline_ref`, `sales_count`, `sales_kobo`, `created_at`, `updated_at`.

### G. Payment plans (should have) `GET /plans`

`plan_ref`, `name`, `months`, `interest_pct`, `active`, and the estates it applies to. So Tri-OP's copy can never drift from yours.

### H. Settlements and payouts (should have) `GET /settlements`

Money Tri-Pay has paid to Triconna's bank, for reconciliation in Accounting: `id`, `date`, `amount_kobo`, `fees_kobo`, `payment_ids[]`, `reference`.

### I. Refunds and reversals (nice to have) `GET /refunds`

`id`, `payment_id`, `amount_kobo`, `reason`, `status`, `created_at`.

### J. Event log (nice to have) `GET /events?updated_since=`

Every event Tri-Pay has sent to Tri-OP: `id`, `type`, `sent_at`, `delivery_status` (`delivered`, `failed`, `retrying`), `last_error`. Plus `POST /events/{id}/resend`. So a missed event can be found and replayed.

### K. Who am I (nice to have) `GET /me`

Returns the key's name and the lists it may read. Tri-OP shows this on its connection screen.

## 3. Status words (please use exactly these)

| Group in Tri-OP | Payment `status` | Meaning |
|---|---|---|
| **Awaiting payment** | `awaiting_payment` | Started or promised, nothing paid yet. |
| | `pending_confirmation` | Client says paid or proof uploaded, not confirmed. |
| **Paid** | `paid` | Confirmed. |
| **Failed** | `failed`, `cancelled`, `expired` | Will not complete. |
| | `refunded` | Money returned. |

## 4. Example: one payment

```json
{ "data": [ {
    "id": "PAY-5521", "purchase_id": "PUR-2031", "subscription_id": "7f71eeac-fca5-4b5d-8356-7bc4c1a62922",
    "sale_ref": "SAL-2026-00123", "client_id": "0b6b30c6-f8dc-4148-a795-b8bacd733c3e",
    "amount_kobo": 48000000, "status": "awaiting_payment", "method": "bank_transfer", "instalment_no": 0,
    "receipt_ref": null, "created_at": "2026-12-21T10:00:00Z", "paid_at": null, "failure_reason": null
  } ], "next": null }
```

## 5. How we will check it

In Tri-OP, Admin → Integrations → Tri-Pay connection → **Check what Tri-Pay shares** lists which of these addresses answered. When every list in sections A to C shows **Available**, **Pull from Tri-Pay now** brings the payments and purchases in, and they appear in Tri-OP under Finance → Tri-Pay, grouped as Awaiting payment, Paid and Failed.

Please reply with the exact addresses you provide for each list, and the status words if any differ from section 3.
