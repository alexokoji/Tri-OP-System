---
title: "Purchases and payments: what you need"
subtitle: "For the Tri-Pay developer · Triconna"
---

Hi. Everything you asked about is below, with Node.js samples you can copy. Please go through it and set it up. That is all we need from your side.

The **API key was sent to you on WhatsApp** earlier. It now has `inspections:read`, `clients:read`, `sales:write` and `inventory:read`. Your **company code** is in the answer to `GET /api/v1/me` (field `company.code`). The **webhook secret** comes to you on WhatsApp too.

Base address: `https://ops.triconna.com`. Money is always a whole number of **kobo** (₦1 = 100 kobo). Dates are `YYYY-MM-DD`.

# 1. Create a purchase

`POST /api/v1/purchases`. Send an `Idempotency-Key` so a retry never creates a second sale.

```js
const res = await fetch('https://ops.triconna.com/api/v1/purchases', {
  method: 'POST',
  headers: {
    Authorization: `Bearer ${process.env.TRIOP_API_KEY}`,
    'Content-Type': 'application/json',
    'Idempotency-Key': 'order-1001',          // your own unique value for this order
  },
  body: JSON.stringify({
    inspection_code: 'INS-AB12-CD34',
    external_ref: 'TP-ORDER-1001',            // your purchase id. We keep it.
    realtor_ref: 'TP-RLT-100',                // leave this line out if there is no referral
    plots: [{ plot_id: '3f0c…-plot-uuid', plan_ref: 'TP-OUTRIGHT' }],
  }),
});
const { data } = await res.json();
```

## Outright

Use a plan with `months: 0`. Request as above. (`deposit_kobo` is `0` here because the whole price is the one payment.) Response `201`:

```json
{ "data": {
  "client_id": "c5d1…", "inspection_code": "INS-AB12-CD34", "external_ref": "TP-ORDER-1001",
  "sales": [{
    "sale_id": "9a7e…", "sale_no": "SAL-2026-00051", "plot_id": "3f0c…",
    "price_kobo": 500000000, "deposit_kobo": 0, "plan_name": "Outright",
    "installments": [ { "seq": 1, "due_date": "2026-12-21", "amount_kobo": 500000000 } ]
  }] } }
```

## Instalments (12 months, first payment now)

Same request with `plan_ref: 'TP-12M'`. Response `201`:

```json
{ "data": {
  "client_id": "c5d1…", "inspection_code": "INS-AB12-CD34", "external_ref": "TP-ORDER-1002",
  "sales": [{
    "sale_id": "b81c…", "sale_no": "SAL-2026-00052", "plot_id": "3f0c…",
    "price_kobo": 550000000, "deposit_kobo": 45815000, "plan_name": "12 months",
    "installments": [
      { "seq": 1,  "due_date": "2026-12-21", "amount_kobo": 45815000 },
      { "seq": 2,  "due_date": "2027-01-21", "amount_kobo": 45835000 },
      { "seq": 3,  "due_date": "2027-02-21", "amount_kobo": 45835000 }
    ] } ] } }
```

(The list continues to instalment 12; it is cut short here.)

Several plots: put each in `plots`. It is **all or nothing**: if one plot is not free, nothing is created (`409`). Each plot becomes its own sale and is taken off the market at once.

**Errors:** `404` unknown inspection code · `422` inspection not done yet, or no client form for that code, or a plot from another estate · `409` plot already sold · `400` plan not offered for that estate.

# 2. Plans: where `plan_ref` comes from

**You own the plans.** You send them to us, and the `plan_ref` is **your own id** for the plan. We never invent it.

Send each estate's plans once (and again when they change) as a signed `plan.template.synced` event (how to sign is in section 5):

```js
await sendEvent('plan.template.synced', {
  estate_ref: 'TP-EST-12',            // your estate id (we have it on the estate), or the estate code
  plans: [
    { plan_ref: 'TP-OUTRIGHT', name: 'Outright', months: 0,  deposit_pct: 0,    uplift_pct: 0  },
    { plan_ref: 'TP-12M',      name: '12 months', months: 11, deposit_pct: 8.33, uplift_pct: 10 },
  ],
  replace_all: true,                  // optional. Plans you leave out are switched off.
});
```

You can read back what we hold: `GET /api/v1/estates/{estate_id}`, field `plans` (scope `inventory:read`).

| Field | Meaning |
|---|---|
| `months` | Number of **monthly instalments after the deposit**. `0` means outright. |
| `deposit_pct` | Share of the price paid **on day one**, in percent. |
| `uplift_pct` | Percent added to the plot price for this plan (use `0` for none). |

## The deposit and `deposit_kobo`

* **When the plan is synced (normal case): you do not send `deposit_kobo`.** Tri-OP works the deposit and the schedule out from the plan, and ignores `deposit_kobo`.
* **First instalment is part of the duration.** For 12 months with the first payment today: `months: 11` and `deposit_pct: 8.33`. That is 1 payment today plus 11 monthly ones, 12 in all. For "12 months, first payment next month" use `months: 12`, `deposit_pct: 0`.
* **If you do not want to use plans at all:** leave `plan_ref` out and send `deposit_kobo` (the first payment). Then send your own exact schedule with `plan.published`:

```js
await sendEvent('plan.published', {
  sale_ref: 'SAL-2026-00052',
  installments: [ { due_date: '2026-12-21', amount_kobo: 45815000 }, /* … */ ],   // must add up to the sale price_kobo
});
```

The total must equal the sale `price_kobo`. It is refused (`409`) once a payment has been allocated.

# 3. Several plots, one payment

Send **one** `payment.confirmed` with your `external_ref` as `purchase_ref`. Tri-OP shares the money across that purchase's sales **in proportion to what each still owes**, so the plots move together. You do not send one event per sale.

```js
await sendEvent('payment.confirmed', {
  payment_id: 'TP-PAY-5521',          // unique for this payment
  purchase_ref: 'TP-ORDER-1001',      // the external_ref you sent when you created the purchase
  amount_kobo: 100000000,
  receipt_ref: 'TP-RCT-9001',
  confirmed_at: '2026-12-21T10:05:00Z',
});
```

Answer `200`: `{"status":"processed","type":"payment.confirmed"}`. A repeat of the same `event_id` answers `duplicate`. If you send the same `payment_id` again under a new `event_id`, it is still counted once.

* `422` if the amount is more than the whole purchase still owes.
* `404` if no open sale has that `purchase_ref`.
* If you would rather do one payment per plot, send `sale_ref` (the `sale_no`) instead of `purchase_ref`. A single plot's `external_ref` also works as `sale_ref` **only** when that purchase has one plot.

When a sale's balance reaches zero, Tri-OP marks that plot **paid** by itself.

# 4. `realtor_ref`

* Send the **Tri-Pay realtor id** (for example `TP-RLT-100`). It is the `tripay_realtor_ref` we hold for the realtor, and it is what your commission events use.
* Where to get it: the `referral.tripay_realtor_ref` field of `GET /api/v1/subscriptions/{id}`.
* **No referral:** leave `realtor_ref` out of the request. Do not send an empty string.

# 5. Sending events to us (signing)

All events go to `POST https://ops.triconna.com/integrations/tripay/webhooks`.

```js
const crypto = require('crypto');

async function sendEvent(type, data) {
  const body = JSON.stringify({
    event_id: crypto.randomUUID(),     // keep the same id if you retry
    type,
    company_code: process.env.TRIOP_COMPANY_CODE,
    data,
  });
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = crypto.createHmac('sha256', process.env.TRIOP_WEBHOOK_SECRET).update(ts + '.' + body).digest('hex');
  const r = await fetch('https://ops.triconna.com/integrations/tripay/webhooks', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-tripay-timestamp': ts, 'x-tripay-signature': sig },
    body,
  });
  return { status: r.status, body: await r.json() };
}
```

Any `2xx` means received. Retry anything else with the **same** `event_id`. The timestamp must be within 5 minutes.

# Order of work

1. Send `plan.template.synced` for each estate.
2. `GET /api/v1/subscriptions/{id}` when the customer lands on checkout.
3. `POST /api/v1/purchases` when they choose plots and a plan.
4. `payment.confirmed` for every payment.

That is all. The longer reference we sent before still applies for everything else.
