# Realtors between Tri-OP and Tri-Pay: how the two systems stay in step

For the Tri-Pay developer. Tri-OP is the mother system: every realtor exists in Tri-OP, whoever created them. A realtor created in Tri-OP is **sent to Tri-Pay automatically**, the same way a realtor created in Tri-Pay is sent to Tri-OP. This page says exactly what Tri-Pay must receive, what it must answer, and what it must send back.

Everything uses the connection that is already set up: your address, your API key (Tri-OP sends `Authorization: Bearer <your key>`), and the webhook secret that signs each message.

---

## 1. The whole flow in plain words

**A. A realtor is created in Tri-OP** (walk-in, the website form, a referral link, staff entering them)

1. Tri-OP saves the realtor and, at once, sends Tri-Pay a `realtor.registered` message (section 3).
2. Tri-Pay creates the realtor in its own system (not an Associate yet, no referral code yet) and gives them a Tri-Pay ID (`tripay_realtor_ref`).
3. Tri-Pay tells Tri-OP that ID, either in the answer to step 1 or by sending Tri-OP its own `realtor.registered` message straight afterwards (section 4).
4. Triconna onboards the realtor in Tri-OP: physical session, three CBTs, documents, Form C.
5. When Form C is approved, **Tri-OP inducts the realtor at once and makes the referral code itself** (nothing waits for Tri-Pay). The code works on the website and on client forms straight away.
6. Tri-OP sends `realtor.inducted` with **the same Tri-Pay ID** and **the referral code it made** (section 5). Tri-Pay creates the Associate account **with that code** and may answer with `associate.created` (section 6) so the two systems are linked.
7. From then on, level changes, going inactive or exiting are sent from Tri-Pay with `realtor.stage_changed` (section 7).

**B. A realtor is created in Tri-Pay** (they sign up there)

1. Tri-Pay sends Tri-OP `realtor.registered` (Tri-OP's section 2.2 in the Integration Reference). Tri-OP records them and starts onboarding.
2. From step 4 above onwards the onboarding is the same, **but here Tri-Pay creates the Associate account and the code**: when Form C is approved Tri-OP sends `realtor.inducted`, Tri-Pay creates the account and sends `associate.created` with the code, and only then is the realtor Inducted in Tri-OP.

Tri-OP never sends a realtor back to Tri-Pay that came from Tri-Pay, so nobody is created twice.

**One rule:** Tri-OP will not send `realtor.inducted` for a realtor until Tri-Pay has confirmed it knows them (it holds the induction and says "Waiting for Tri-Pay to confirm it has registered this realtor"). So Tri-Pay must always confirm, by one of the two ways in section 4.

---

## 2. How every message from Tri-OP arrives

```
POST <your address>/v1/events
Content-Type: application/json
Authorization: Bearer <your API key>
idempotency-key: <unique per message, the same on every retry>
x-triop-timestamp: 1766313600
x-triop-signature: <hex HMAC-SHA256 of "<timestamp>.<exact body text>" using the webhook secret>
```

Body: `{ "topic": "...", "payload": { ... } }`

- **Check the signature** (same text, same secret, compare in constant time) and refuse a timestamp older than 5 minutes.
- **Answer `2xx`** to say "received". Any other answer, or no answer, makes Tri-OP's message be retried after 10 s, 20 s, 40 s and so on up to an hour, 8 tries in all. Use the `idempotency-key` to ignore a repeat you already handled.
- Answers Tri-OP understands: `400` the message was invalid, `401` key/signature/time refused, `409` Tri-Pay cannot match the realtor, `503` try again later.

---

## 3. Tri-OP → Tri-Pay: `realtor.registered`

Sent the moment a realtor is created in Tri-OP.

```json
{ "topic": "realtor.registered",
  "payload": {
    "realtor_ref": "0f6c1c3e-9b7e-4a52-8f0e-3f6b6a1d2c11",
    "name": "Ada Obi",
    "phone": "+2348012345678",
    "email": "ada@mail.com",
    "how_heard": "Instagram",
    "source": "referral",
    "onboarding_batch": "Batch 12",
    "address": "12 Admiralty Way, Lekki",
    "upline_ref": "TP-12",
    "upline_referral_code": "TARP100",
    "created_in": "tri-op",
    "registered_at": "2026-12-23T09:30:00.000Z" } }
```

| Field | Meaning |
|---|---|
| `realtor_ref` | **Tri-OP's ID for the realtor. Keep it** and send it back in every message about this realtor. |
| `name`, `phone`, `email`, `address` | The person. `phone` is in `+234…` form. `email`, `how_heard`, `onboarding_batch`, `address` can be `null`. |
| `source` | How they came: `referral`, `consultant_campaign`, `triconna_ads`, `walk_in` or `organic`. |
| `upline_ref`, `upline_referral_code` | Who introduced them, when it was an Associate: that person's Tri-Pay ID and referral code. `null` when there is no upline (or Tri-Pay's ID for the upline is not known yet). |
| `created_in` | Always `tri-op` here. |

What Tri-Pay does: create the realtor as a **pending** person: no Associate account, no referral code, not able to earn. If a realtor with the same phone number already exists in Tri-Pay, link to that one instead of creating a second.

---

## 4. Tri-Pay → Tri-OP: confirm the realtor and give your ID

Do **one** of these (both is fine).

**(a) Answer the message with your ID.** Reply `200` with a small JSON body:

```json
{ "tripay_realtor_ref": "TP-88" }
```

(A plain `204` with no body means "received" only. Then do (b).)

**(b) Send Tri-OP a `realtor.registered` event** to the webhook address (Tri-OP's Integration Reference, section 2.1 for the signing), carrying both IDs:

```json
{ "event_id": "evt-2001", "type": "realtor.registered", "company_code": "TRC",
  "data": { "realtor_ref": "0f6c1c3e-9b7e-4a52-8f0e-3f6b6a1d2c11", "tripay_realtor_ref": "TP-88",
            "name": "Ada Obi", "phone": "08012345678" } }
```

Tri-OP finds the realtor by `realtor_ref` (or by the phone number) and links them. It does **not** create a second realtor.

---

## 5. Tri-OP → Tri-Pay: `realtor.inducted`

Sent when onboarding is finished and Form C is approved. Same headers as section 2; `idempotency-key` is `realtor.inducted:<realtor_ref>`. For a realtor **created in Tri-OP** it is a notice: Tri-OP has already inducted them and made the code (`created_in` is `"tri-op"`, `inducted` is `true`, `referral_code` is set). Create the Associate account with **that exact code**. For a realtor created in Tri-Pay there is no `referral_code`: you create the account and the code.

```json
{ "topic": "realtor.inducted",
  "payload": { "realtor_ref": "0f6c…", "tripay_realtor_ref": "TP-88", "name": "Ada Obi", "phone": "+2348012345678",
               "email": "ada@mail.com", "source": "referral", "upline_ref": "TP-12", "upline_referral_code": "TARP100",
               "referral_code": "AO482915", "created_in": "tri-op", "inducted": true,
               "referral_earner": { "type": "associate", "realtor_ref": "7a1b…" } } }
```

`tripay_realtor_ref` is **always** the ID you gave in section 4. Tri-Pay creates the Associate account and the referral code now. If it cannot match the ID, answer `409`.

---

## 6. Tri-Pay → Tri-OP: `associate.created`

```json
{ "event_id": "evt-2002", "type": "associate.created", "company_code": "TRC",
  "data": { "realtor_ref": "0f6c…", "tripay_realtor_ref": "TP-88", "referral_code": "ADA88" } }
```

Tri-OP marks the realtor **Inducted** and stores the referral code. From that moment the code is valid on the website and on client forms. Safe to repeat.

## 7. Tri-Pay → Tri-OP: `realtor.stage_changed`

```json
{ "event_id": "evt-2003", "type": "realtor.stage_changed", "company_code": "TRC", "data": { "tripay_realtor_ref": "TP-88", "level": 2 } }
{ "event_id": "evt-2004", "type": "realtor.stage_changed", "company_code": "TRC", "data": { "tripay_realtor_ref": "TP-88", "stage": "inactive" } }
```

`stage` is `inducted`, `maverick`, `inactive` or `exited`; `level` is 1, 2 or 3. Details and error answers are in the Integration Reference, section 2.4.

---

## 8. Realtors that existed before the connection

In Tri-OP: Admin Console → Integrations → Tri-Pay connection → **Send realtors to Tri-Pay**. This sends a `realtor.registered` message for every realtor Tri-Pay has not been told about. It is safe to press again: a realtor is sent once. Tri-Pay answers each as in section 4.

## 9. Checklist for Tri-Pay

- [ ] Accept `POST /v1/events` with `topic` and `payload`; verify the signature and the time.
- [ ] On `realtor.registered`: create a pending realtor (or link an existing one by phone), keep `realtor_ref`, answer `200 {"tripay_realtor_ref": "…"}` or send Tri-OP the confirming event.
- [ ] On `realtor.inducted`: find the realtor by `tripay_realtor_ref`. If `referral_code` is present (a realtor created in Tri-OP), create the Associate account **with that code**; if not (a realtor created in Tri-Pay), create the account and the code. Then send `associate.created`.
- [ ] Send `realtor.stage_changed` for level, inactive and exited.
- [ ] Ignore a repeated `idempotency-key`; answer `2xx` quickly and do heavy work afterwards.
