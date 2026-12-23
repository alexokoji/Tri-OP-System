# Receiving realtors from Tri-OP: quick guide for Tri-Pay

**What changed.** When a realtor is created in Tri-OP, Tri-OP now sends it to Tri-Pay straight away. Same connection as before: your address, your API key, the signed `POST /v1/events`.

**What Tri-Pay needs to do (3 things):**

**1. Accept the new message.** `POST /v1/events` now also receives `topic: "realtor.registered"`. Check the signature and time as you already do for `realtor.inducted`.

```json
{ "topic": "realtor.registered",
  "payload": { "realtor_ref": "0f6c…", "name": "Ada Obi", "phone": "+2348012345678", "email": "ada@mail.com",
               "source": "referral", "upline_ref": "TP-12", "upline_referral_code": "TARP100", "created_in": "tri-op" } }
```

Create the realtor in Tri-Pay as **pending** (no Associate account, no referral code yet). If the phone number already exists, use that one. Keep `realtor_ref` (Tri-OP's ID).

**2. Tell Tri-OP your ID for them.** Reply `200` with `{ "tripay_realtor_ref": "TP-88" }`. Or reply `204` and then send Tri-OP your usual `realtor.registered` event with both `realtor_ref` and `tripay_realtor_ref`. Tri-OP links the same person; it does not make a second one.

**3. Carry on as before.** When Triconna approves the realtor, Tri-OP sends `realtor.inducted` with **the same** `tripay_realtor_ref`. Create the Associate account and referral code, then send `associate.created` as you do today. Level or status changes still come from you as `realtor.stage_changed`.

**Good to know**
- Tri-OP waits to send `realtor.inducted` until you have confirmed the realtor (step 2).
- Any `2xx` means received. Anything else is retried (10 s, 20 s, 40 s … up to an hour, 8 tries). Ignore a repeated `idempotency-key`.
- Realtors that were created in Tri-Pay are never sent back to you.
- Realtors created in Tri-OP before today can be sent in one go from Tri-OP; they arrive as the same message.

Full details: Tri-Pay-Receiving-Realtors.
