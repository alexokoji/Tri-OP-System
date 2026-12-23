# Checkout changes for Tri-Pay

**For the Tri-Pay developer.** These are the changes on the Tri-OP side that the checkout and the purchase save must now handle. Everything arrives in the call you already make: `GET /api/v1/subscriptions/{subscription_id}`.

## 1. Initial deposit (new, please build)

Each estate in Tri-OP has an **initial deposit percentage** (for example Velcrest 20%, another estate 30%). Every buyer of that estate pays it first, and the installment plan spreads the rest. **Nobody chooses it**: not the client, not Tri-OP staff. It is already known from the estate, for website customers and for sales started in Tri-OP alike.

```json
"initial_deposit": { "pct": 25, "kobo": 105000000, "total_kobo": 420000000, "balance_kobo": 315000000 },
"form": { "extra": { "plots_total_kobo": 420000000, "initial_deposit_pct": 25, "initial_deposit_kobo": 105000000 } },
"estate": { "initial_deposit_pct": 25, "...": "..." }
```

| Field | Meaning |
|---|---|
| `initial_deposit.pct` | The estate's percentage. |
| `initial_deposit.kobo` | `total_kobo × pct`, rounded to whole naira. **The first payment.** |
| `initial_deposit.total_kobo` | The sum of `chosen_plots[].price_kobo`. |
| `initial_deposit.balance_kobo` | `total_kobo − kobo`. **What the installment plan spreads.** |

`initial_deposit` is `null` when the estate has no deposit set. Then keep your current behaviour.

**The checkout must:**
1. Replace the fixed 50% with `initial_deposit.pct`. Show the client the amount `initial_deposit.kobo` as the first payment.
2. Let the client choose an installment plan for `balance_kobo` only. The plan's own deposit percentage is not used when `initial_deposit` is present.
3. Save it in the purchase snapshot (for example `initial_deposit: { pct, kobo }`).
4. Check that `kobo + balance_kobo = total_kobo`.

## 2. What the subscription answer now guarantees

- **Blank answers are `null`**, never empty text.
- **Phone numbers are `+234…`** (client, alternate, next of kin, `form.extra.work_phone`).
- **Identification:** `person.profile.id_type` and `id_number_masked` are always present when the client has a NIN (`id_type` is `"nin"`). Other types come as `drivers_license`, `passport`, `voters_card` or `other`.
- **Chosen plots and prices** are in `form.extra` (`plot_N_id`, `plot_N_number`, `plot_N_block`, `plot_N_size_sqm`, `plot_N_price_kobo`, `plots_quantity`, `plots_total_kobo`, `currency`) and in `chosen_plots[]`. The two agree.
- **Referral:** `referral` is `null` for a direct sale, or `{ code, realtor_id, tripay_realtor_ref, realtor_name }`.
- **Plots stay `available`** in `chosen_plots` until your purchase call takes them.

## 3. Sales started by staff in Tri-OP

When staff convert a lead, Tri-OP saves the filled form as a subscription and opens your checkout at `/checkout?id=<subscription_id>`. It is the same call and the same data as for a website customer. A sale can only start after the client has inspected the estate, so `can_proceed_to_payment` is `true`.

A returning client who already inspected the estate gets a **new inspection code for each new purchase** (a new `subscription_id`). Use the `code` of the subscription you read.

## 4. Saving the sale: `POST /api/v1/purchases`

Send `inspection_code`, `plots[{plot_id, plan_ref}]`, `realtor_ref` and your `external_ref` as before, with an `Idempotency-Key`. **Do not send a deposit.** Tri-OP builds each sale's schedule from the estate's deposit and the plan's months. The answer's `sales[].installments` starts with the deposit, then the instalments, and they add up to the price. Tri-OP marks the lead as won.

## 5. How to test

1. In Tri-OP, set the estate's initial deposit (Property Inventory → the estate → Edit) to 25%.
2. Convert a lead for that estate (or book from the website). Open the checkout link.
3. The first payment must be 25% of the plots' total. The plan spreads the other 75%.
4. Pay. The sale in Tri-OP shows the deposit as its first instalment.

*Realtors created in Tri-OP reach Tri-Pay as `realtor.registered`; see **Tri-Pay-Receiving-Realtors**.*
