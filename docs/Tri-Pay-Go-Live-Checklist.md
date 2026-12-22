# Tri-Pay go-live checklist

**Tri-OP side (Admin console → Integrations → Tri-Pay connection → Change)**
1. Tri-Pay address: the base address Tri-Pay gave. The referral check (`/api/realtor-referral`) and checkout (`/checkout`) addresses fill in by themselves.
2. Tri-Pay API key: paste the key Tri-Pay sends privately. It is stored scrambled and never shown again.
3. New webhook secret: press it once, copy the secret, and give it to the Tri-Pay developer privately (not by email or in a document). It is used to sign events in both directions.
4. Test connection: all ticks must be green. Then Test a referral code with a real realtor code.

**Give to Tri-Pay (privately)**
* Webhook address and company code (shown on the same card).
* The webhook secret.
* A Tri-OP API key with `inspections:read`, `clients:read`, `sales:write`, `inventory:read`.

**Get from Tri-Pay**
* The API key (they said it comes through a secure channel).
* Confirmation that events to Tri-OP use `x-tripay-timestamp` and `x-tripay-signature` and the body `{event_id, type, company_code, data}`, for `realtor.registered`, `associate.created`, `realtor.stage_changed`, `plan.published` and `payment.confirmed`.
* Confirmation that a realtor is registered in Tri-Pay (`realtor.registered`) before Tri-OP sends `realtor.inducted`.
