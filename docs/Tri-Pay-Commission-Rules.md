# Commissions: the rule Tri-Pay must follow, and what Tri-OP needs to see

**For the Tri-Pay developer.** Tri-OP now reads every commission from `GET /api/v1/commissions` and checks it against Triconna's policy. This note says what the policy is and which fields Tri-OP needs on each commission, so the check can be exact.

## 1. The policy

Rates are set by Triconna in Tri-OP's Admin Console (today: Level 1 **10%**, Level 2 **12%**, Level 3 **15%**, upline referral **3%**).

1. **The realtor who made the sale earns their level's rate.** A Level 1 realtor earns the full **10%**.
2. **The upline who referred that realtor earns the referral rate, as well.** **3%** of the same sale.
3. **These are two separate amounts.** The 3% is *extra money set aside* for the upline. It is **never taken out of the realtor's 10%**, and the two rates are never split or shared. A realtor must never receive 8% or 7% because they have an upline.
4. Both commissions are worked out on the **same base**, the amount paid (each confirmed payment, or the sale value, whichever Tri-Pay uses), and both follow it identically.
5. A realtor with no upline has one commission. A realtor with an upline has two. Each has **its own ID**.

Example: the client pays ₦6,000,000. The Level 1 realtor earns ₦600,000 (10%). Their upline earns ₦180,000 (3%). The company pays ₦780,000 in total, not ₦600,000.

## 2. Fields Tri-Pay must send on each commission

| Field | Meaning |
|---|---|
| `id` | Unique. The upline's commission has its own, different `id`. |
| `kind` | `direct` for the realtor who made the sale, `upline` for the referral award. |
| `realtor_ref` | Tri-Pay's ID of the person **being paid** (`tripay_realtor_ref`). |
| `source_realtor_ref` | For `upline` only: the realtor whose sale earned it. |
| `rate_pct` | The rate used, for example `10` or `3`. |
| `base_kobo` | The amount the rate was applied to, in kobo. |
| `amount_kobo` | The commission: `base_kobo × rate_pct / 100`. |
| `status` | `calculated`, `approved`, `paid`, or `reversed`. |
| `sale_ref` or `purchase_id` | The sale number, or the purchase, it belongs to. |
| `payment_id` | The payment that earned it, if commission follows payments. |

## 3. What Tri-OP does with them

- Every commission appears in Tri-OP under Finance → Commissions and in the realtor's TARP Network totals.
- Tri-OP shows the **rate Tri-Pay reports** and what it was applied to. It no longer works out a rate by dividing by the sale price, because commission follows payments, which made a correct 10% look like 5% or 8%.
- If `rate_pct` (or `amount_kobo ÷ base_kobo`) differs from the policy, the commission is flagged in red, for example: "Tri-Pay used 8% but the policy for Level 1 is 10%."

## 4. How to check it

In Tri-Pay, make a sale for a realtor who has an upline and confirm a payment. Tri-OP should show **two** commissions for it, the realtor's at their level rate and the upline's at 3%, and neither should be flagged.
