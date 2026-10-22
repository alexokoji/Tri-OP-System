# Tri-OP ↔ Tri-Pay: estates, plans, prices and plot changes (inventory area)

Additions to `integration-contract-tripay.md`. Same signing, idempotency (`event_id`) and retry rules. Money is integer kobo.

## Tri-Pay → Tri-OP (inbound events)

| `type` | `data` | Effect in Tri-OP |
|---|---|---|
| `plan.template.synced` | `estate_ref`, `plans[{plan_ref, name, months, deposit_pct, uplift_pct, active?}]` (or one plan's fields beside `estate_ref`), `replace_all?` | Upserts the estate's payment-plan templates (`months` 0 = pay in full). With `replace_all`, templates not listed are switched off. |
| `plan.template.removed` | `estate_ref`, `plan_ref` | Switches the template off for new sales. Existing sales keep their terms. |
| `estate.prices.synced` | `estate_ref`, `prices[{size_sqm, price_kobo}]` | Stores the price list. Plots still for sale (available, reserved, withheld) take the new price; plots in a sale and every existing sale keep theirs. |

`estate_ref` is the estate's `tripay_estate_ref`; the estate code is accepted too. An unknown estate returns 404 (Tri-Pay retries). Invalid terms return 400.

## Tri-OP → Tri-Pay (outbox topics)

| `topic` | `payload` |
|---|---|
| `sale.created` | as before, plus `list_price_kobo` and `installments[{due_date, amount_kobo}]` when the sale was made under a synced plan (Tri-OP generated the schedule; Tri-Pay shows it to the client and may still publish its own with `plan.published` while nothing is paid). |
| `plot.transferred` | `sale_ref`, `request_ref`, `plot`, `from_client{name, phone, email}`, `to_client{...}`, `reason` |
| `plan.restructured` | `sale_ref`, `request_ref`, `plan_ref`, `plan`, `balance_kobo`, `reason`, `installments[{due_date, amount_kobo, paid_kobo}]` (the full new schedule) |
| `plot.revoked` | `sale_ref`, `request_ref`, `plot`, `client`, `paid_kobo`, `refund_kobo`, `outstanding_written_off_kobo`, `reason`, `plot_released`. Tri-Pay pays the refund; Tri-OP posts it to the ledger on approval. |
| `estate.sync_requested` | `estate_ref`, `estate`. Live systems only: asks Tri-Pay to push the estate's plans and prices again. |

In the preview (`DEMO_MODE=true`), `POST /estates/:id/tripay-sync` plays the given plans or prices back through the inbound path as if Tri-Pay had sent them.

## Plot transfer, restructure and revocation

`POST /sales/:id/requests` raises a request (`type`: `transfer`, `restructure`, `revocation`). It goes through the approvals engine with document type `transfer`, `restructure` or `revocation` (chains are created for a company the first time they are needed and are editable under Approval rules; revocations with a refund of ₦1,000,000 or more also need a company executive). On the last approval the change is applied in the same transaction, the outbox event is queued, and the request carries a pending letter. The letter is issued through the documents register; the screen then records its code with `POST /sale-requests/:id/letter`.

Revocation ledger effect: the unpaid part of the receivable is written off (Dr 4000, Cr 1100, source `sale_revocation`) and the refund leaves the bank (Dr 4000, Cr 1010, source `sale_refund`). A closed period refuses the approval with 409 and nothing changes.
