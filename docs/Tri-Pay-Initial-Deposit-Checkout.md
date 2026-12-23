# Initial deposit at checkout: what Tri-Pay needs to change

**For the Tri-Pay developer.** Tri-OP already sends the initial deposit the client agreed with Triconna. The checkout currently shows a fixed 50% as the first payment. It must show the deposit Tri-OP sends instead.

## 1. What Tri-OP sends

`GET /api/v1/subscriptions/{subscription_id}` (the call you already make) now carries the deposit in two places, with the same numbers:

```json
{ "data": {
    "initial_deposit": {
      "pct": 25,
      "kobo": 105000000,
      "total_kobo": 420000000,
      "balance_kobo": 315000000
    },
    "form": { "extra": {
      "plots_total_kobo": 420000000,
      "initial_deposit_pct": 25,
      "initial_deposit_kobo": 105000000
    } }
} }
```

| Field | Meaning |
|---|---|
| `initial_deposit.pct` | The percentage chosen on the sale form (10 to 90). |
| `initial_deposit.kobo` | The deposit in kobo: `total_kobo × pct`, rounded to whole naira. **This is the first payment.** |
| `initial_deposit.total_kobo` | The sum of `chosen_plots[].price_kobo`. |
| `initial_deposit.balance_kobo` | `total_kobo − kobo`. **This is what the installment plan spreads.** |

`initial_deposit` is **`null`** for a customer who came through the website and was given no deposit. Keep your current behaviour for those.

## 2. What the checkout should do

1. If `initial_deposit` is not null, **replace the fixed 50% with `initial_deposit.pct`**. The amount shown and charged now is `initial_deposit.kobo`.
2. The client then chooses an installment plan for `balance_kobo` only (the plan's own deposit percentage is not used when `initial_deposit` is present).
3. Save the deposit with the purchase snapshot, for example `purchases.subscription.initial_deposit = { pct, kobo }`, so the receipt and the schedule show it.
4. Check on your side that `kobo + balance_kobo = total_kobo` and that `total_kobo` equals the sum of the chosen plots' prices.

## 3. What Tri-OP does when you save the sale

When Tri-Pay calls `POST /api/v1/purchases` with the subscription's `inspection_code`, Tri-OP creates the sale with a schedule that starts with the initial deposit (the percentage above) and then the instalments of the plan you send in `plan_ref`. You do **not** need to send `deposit_kobo` (if you do, Tri-OP uses the subscription's deposit instead).

The first line of `sales[].installments` in the answer is the deposit, so you can compare it with what the client paid.

## 4. Quick test

1. In Tri-OP, convert a lead and choose "Initial deposit 25%" on the sale form. Continue to payment.
2. Open the checkout link. The first payment must show 25% of the plots' total, not 50%.
3. Choose a plan. The instalments must add up to the balance, not to the total.
4. Pay. The sale in Tri-OP then shows the deposit as the first instalment.
