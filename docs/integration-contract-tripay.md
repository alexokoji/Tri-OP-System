# Tri-OP ↔ Tri-Pay integration contract (draft for Gate 1)

Status: **draft implemented in Tri-OP, awaiting sign-off by both developers** (Brief §8.1: the contract is signed off in the first two weeks, with Triconna deciding any disagreement).
Everything below is what Tri-OP already implements and tests, so Tri-Pay can build against it and we can change it deliberately.

## Principles
- Anything clients or realtors touch, and anything to do with money moving, lives in Tri-Pay. Internal operations live in Tri-OP.
- Money is an **integer number of kobo**. Dates are `YYYY-MM-DD`; timestamps are ISO 8601 UTC.
- **Nothing counts as paid until Finance confirms** in Tri-Pay. Only `payment.confirmed` posts to the Tri-OP ledger.
- Both directions are **signed, idempotent and retried**.

## Tri-Pay → Tri-OP: `POST /integrations/tripay/webhooks`

Headers: `x-tripay-timestamp` (unix seconds), `x-tripay-signature` = hex `HMAC-SHA256(secret, "<timestamp>.<raw body>")`.
Requests older than 5 minutes are rejected. Body:

```json
{ "event_id": "unique per event", "type": "payment.confirmed", "company_code": "TRC", "data": { } }
```

`event_id` is the idempotency key: a repeat returns `{"status":"duplicate"}` with HTTP 200. A non-2xx response means "retry"; a failed event is reprocessed when re-sent with the same `event_id`.

| `type` | `data` | Effect in Tri-OP |
|---|---|---|
| `plan.published` | `sale_ref`, `installments[{due_date, amount_kobo}]`, `tripay_ref?` | Stores the schedule. Must total the sale price. Cannot replace a plan that already has payments. |
| `payment.pending` | `payment_id`, `sale_ref`, `amount_kobo`, `proof_url?`, `paid_on?` | Shows "pending" to Finance; notifies finance officers. Not counted as paid. |
| `payment.confirmed` | `payment_id`, `sale_ref` **or** `purchase_ref` (your purchase `external_ref`, for a payment that covers several plots: shared across its sales in proportion to what each owes), `amount_kobo`, `receipt_ref?`, `confirmed_at?` | Marks paid, allocates first-in-first-out to installments, updates the sale, moves the plot to *fully paid* when the balance reaches zero, **posts the journal**. Safe to send twice. Rejected with 422 if it exceeds the balance. |
| `payment.rejected` | `payment_id`, `reason?` | Marks rejected (a confirmed payment cannot be rejected: 409). |
| `deposit.confirmed` | `reservation_id` | Stops the reservation from expiring. |
| `commission.calculated` | `commission_id`, `sale_ref?`, `realtor_ref`, `amount_kobo` | Records the schedule line. |
| `commission.approved` | as above, plus `approved_by?` | Posts the commission payable once. |
| `realtor.registered` | `tripay_realtor_ref`, `name`, `phone`, `email?`, `referral_code?` (their own code), `referred_by_code?` | A realtor signed up in Tri-Pay (or an account was made for them). Tri-OP records them for onboarding (session, CBTs, documents, Form C). They are **not** an Associate yet: their code is not valid on client forms until Form C is approved here. Safe to repeat. |
| `associate.created` | `realtor_ref` (the Tri-OP realtor id we sent) or `tripay_realtor_ref`, plus `referral_code` | Realtor becomes an Associate; the referral code becomes valid on Form A. Safe to repeat. |
| `realtor.stage_changed` | `tripay_realtor_ref`, `stage?` (`inducted`, `maverick`, `inactive`, `exited`), `level?` (1, 2 or 3); at least one | Mirrors stage and performance-level changes made in Tri-Pay. |
| `ticket.created` | `ticket_ref`, `subject`, `description?`, `category?`, `sale_ref?`, `client_phone?`, `client_email?`, `client_name?` | Opens a CX ticket linked to the client, sale and plot. Safe to repeat. |
| `realtor.lead_submitted` | `name`, `phone?`, `email?`, `realtor_ref`, `campaign?`, `property_interest?` | Creates a CRM lead attributed to the realtor, with a protection window (default 30 days) against conflicting claims. |

## Tri-OP → Tri-Pay (transactional outbox, retried with backoff)

Calls Tri-OP makes to Tri-Pay (confirmed by the Tri-Pay developer, production):
* Every call carries `Authorization: Bearer <Tri-Pay API key>`.
* Referral check: `GET {base}/api/realtor-referral?realtor-ref-code=CODE` answers `200 {"is-valid": true|false}`; `401` and `503` also carry `{"is-valid": false}` and mean "key refused" / "Tri-Pay unavailable", never "invalid code". A `false` with `200` stops the subscription until the code is corrected or removed.
* Checkout: after the subscription is saved the customer is sent to `{base}/checkout?id=<subscription UUID>` (browser redirect, no header). Tri-Pay then reads the subscription from Tri-OP.
* Events: `POST {base}/v1/events` (below). `204` = processed or already processed, `400` invalid, `401` bad key/signature/timestamp, `409` realtor could not be matched (the realtor must have registered in Tri-Pay first, and `tripay_realtor_ref` is the id Tri-Pay gave in `realtor.registered`), `503` retry later. The Admin console's "Test connection" checks the address, the key and Tri-Pay's availability.

Delivered to `POST {TRIPAY_BASE_URL}/v1/events` with headers `idempotency-key`, `x-triop-timestamp`, `x-triop-signature` (same HMAC scheme) and body `{ "topic": "...", "payload": { } }`.

| `topic` | `payload` |
|---|---|
| `sale.created` | `sale_ref`, `client{name, phone, email}`, `plot{id, number, estate_ref, estate, size_sqm}`, `plan_ref`, `price_kobo`, `deposit_kobo`, `realtor_ref` |
| `ticket.replied` | `ticket_ref`, `message`, `agent` | A staff reply to a ticket the client raised in Tri-Pay. |
| `ticket.status_changed` | `ticket_ref`, `status` (`resolved`, `closed`), `resolution?` | The outcome, so the client sees it in the app. |
| `installment.reminder` | `sale_ref`, `installment_seq`, `due_date`, `outstanding_kobo`, `days_overdue`, `client_name` | Asks Tri-Pay to remind the client of an overdue installment (collections "Remind"). |
| `offline_payment.recorded` | `sale_ref`, `payment_ref`, `amount_kobo`, `channel`, `paid_on` (cash / bank lodgement approved by a second officer) |

| `realtor.inducted` | `realtor_ref`, `name`, `phone`, `email`, `source`, `upline_ref`, `upline_referral_code`, `referral_earner{type, realtor_ref}` | Sent when TARP Admin approves Form C. Tri-Pay creates the Associate account and referral code, then replies with `associate.created`. |

Planned next: `plan.restructured`, `plot.transferred`, `plot.revoked`.

## Open questions for Gate 1
1. **Second-officer rule for large payments (FIN-02):** does Tri-Pay enforce the threshold on its confirmation screen, or does Tri-OP?
2. **Single sign-on and embedded screens:** OIDC provider vs short-lived signed token; which screens (payment confirmation, commission approval, realtor network).
3. **Plan templates and prices:** how estates and plan templates are synced into Tri-OP (a `plan.template.synced` event is proposed).
4. **Daily reconciliation report:** format and who pulls it.
5. **Refunds, restructures and plot transfers:** event shapes.
