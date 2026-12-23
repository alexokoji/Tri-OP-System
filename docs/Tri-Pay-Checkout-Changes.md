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

## 4. Interest and the final price: Tri-Pay must send them

The price in the subscription (`chosen_plots[].price_kobo`) is the **list price**. When the client picks 6 or 12 months, Tri-Pay adds its interest (for example 10% or 20%), so the price the client pays is higher. **Tri-Pay owns that number, so Tri-Pay must send it back** when it saves the sale, so Tri-OP's records, receivables and commissions use the real price.

`POST /api/v1/purchases` (with an `Idempotency-Key`). Per plot in `plots[]`:

```json
{ "inspection_code": "INS-K7M2-Q9XA",
  "realtor_ref": "TP-88",
  "external_ref": "PUR-2031",
  "plots": [ {
      "plot_id": "2a4b016b-…",
      "plan_ref": "3M",
      "plan_name": "3 months",
      "months": 3,
      "interest_pct": 10,
      "price_kobo": 264000000,
      "installments": [
        { "due_date": "2026-12-23", "amount_kobo": 48000000 },
        { "due_date": "2027-01-23", "amount_kobo": 72000000 },
        { "due_date": "2027-02-23", "amount_kobo": 72000000 },
        { "due_date": "2027-03-23", "amount_kobo": 72000000 }
      ] } ] }
```

(List price ₦2,400,000, deposit 20% = ₦480,000, 3 months at 10% interest: price ₦2,640,000. The four amounts add up to `price_kobo`.)

| Field | Required | Meaning |
|---|---|---|
| `plot_id` | yes | The plot. |
| `plan_ref`, `plan_name` | recommended | Tri-Pay's own plan id and name. It does not have to exist in Tri-OP. |
| `months` | recommended | Number of monthly instalments after the deposit (0 for outright payment). |
| `interest_pct` | recommended | The interest the client chose, for example `10` or `20`. |
| `price_kobo` | recommended | **The total the client pays for this plot, interest included.** Tri-OP checks it equals `list price × (1 + interest_pct/100)`, give or take ₦100. If it does not, the call is refused (`422`) and nothing is created. |
| `installments[]` | optional | Tri-Pay's own schedule, deposit first. If you send it, Tri-OP uses it **exactly**; the amounts must add up to `price_kobo` (otherwise `422`). If you leave it out, Tri-OP builds it: the deposit, then `months` equal instalments of the rest. |

**How the deposit and the interest fit together.** The deposit is the estate's percentage of the **list** price, which is the amount the client already saw and paid before choosing a plan. The interest sits on the whole price, so the instalments are `(price_kobo − deposit)` spread over the months. Example: list ₦2,400,000, deposit 20% = ₦480,000 paid first; 6 months at 10% makes the price ₦2,640,000; the other ₦2,160,000 is split into 6 instalments of ₦360,000.

Tri-Pay does not need to send `deposit_kobo`. Plots in one purchase may use different plans.

The answer returns, per sale: `sale_no`, `price_kobo` (with interest), `list_price_kobo`, `interest_pct`, `months`, `deposit_kobo` and `installments[]` (deposit first). Keep `sale_no`: it is the `sale_ref` on every later `payment.confirmed` event, and Tri-OP checks each payment against these instalments.

If you only send `plan_ref` and Tri-OP knows that plan (synced from Tri-Pay), Tri-OP works the price out from its own copy. Sending `months`, `interest_pct` and `price_kobo` is safer, because the number then always comes from Tri-Pay.

## 5. How to test

1. In Tri-OP, set the estate's initial deposit (Property Inventory → the estate → Edit) to 25%.
2. Convert a lead for that estate (or book from the website). Open the checkout link.
3. The first payment must be 25% of the plots' total. The plan spreads the other 75%.
4. Pay. The sale in Tri-OP shows the deposit as its first instalment.

*Realtors created in Tri-OP reach Tri-Pay as `realtor.registered`; see **Tri-Pay-Receiving-Realtors**.*
