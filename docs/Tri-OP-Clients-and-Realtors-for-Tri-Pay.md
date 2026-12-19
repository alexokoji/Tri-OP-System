---
title: "Tri-OP and Tri-Pay: Clients and Realtors"
subtitle: "A short guide for the Tri-Pay developer · Triconna Real Estate"
---

# 1. What Triconna gives you

| | |
|---|---|
| **Tri-OP API** | `https://ops.triconna.com/api/v1` |
| **Your key** | sent as `Authorization: Bearer YOUR_KEY` (scopes: `inspections:read`, `clients:read`) |
| **Webhook address (you send events here)** | `https://ops.triconna.com/integrations/tripay/webhooks` |
| **Company code** | shown in the Admin Console under Integrations, and sent to you with the secret. Put it in every event as `company_code` |
| **Webhook secret** | given to you separately. You sign every event with it |

# 2. What we need from you

| | |
|---|---|
| **Referral check address** | `GET <your address>?realtor-ref-code=CODE`, answered `{ "is-valid": true }` or `false` |
| **Your API key** | the key Tri-Pay wants Tri-OP to send when it calls you |
| **Your event address** | where Tri-OP sends its events: `POST <your address>/v1/events` |
| **Checkout address** | the page the client is sent to after the subscription form |

We keep these in Tri-OP, in the Admin Console. Send them to us and we will enter them.

# 3. Clients: getting them into Tri-Pay

Everyone who fills the subscription form and clicks **Continue to payment** is saved in Tri-OP as a client. The same applies to clients our sales officers sell to inside Tri-OP, who fill the same form.

1. The client is sent to your checkout address with `?id=SUBSCRIPTION_ID`.
2. Call `GET /subscriptions/{SUBSCRIPTION_ID}`. The answer has:
   - **`client_id`**: the client's ID in Tri-OP. Save it as the key for this person.
   - `person`: name, phone, email, address, profile (ID numbers are masked).
   - `form`: everything they filled in, including terms, signature, employer, next of kin and refund bank account.
   - `chosen_plots` with prices, `estate`, `referral` and a `registration` checklist.
3. Save this on your side. It gives you the record you need so the client can track instalments and see their history.
4. Read one client any time: `GET /clients/{client_id}`.
5. Get the full list: `GET /clients?page=1&page_size=50`. To catch up, add `&created_after=2026-12-01T00:00:00Z`. You can also search with `?phone=` or `?q=`.
6. Optional: Tri-OP can send you a signed webhook when a client is added or changed (`client.created`, `client.updated`). Tell us the address.

# 4. Realtors: Tri-Pay sign-ups come into Tri-OP first

A realtor who signs up in Tri-Pay still has to finish onboarding in Tri-OP (the physical session, the three CBTs, documents and Form C). They cannot earn until that is done.

1. **You send `realtor.registered`** to our webhook address when a realtor signs up or an account is made for them:

```json
{
  "event_id": "UNIQUE-PER-EVENT",
  "type": "realtor.registered",
  "company_code": "COMPANY-CODE",
  "data": {
    "tripay_realtor_ref": "YOUR-ID-FOR-THEM",
    "name": "Ada Obi", "phone": "08012345678", "email": "ada@mail.com",
    "referral_code": "THEIR-OWN-CODE",
    "referred_by_code": "CODE-OF-WHOEVER-REFERRED-THEM"
  }
}
```

2. Tri-OP records them for onboarding. Sending the same realtor twice records them once. Until Form C is approved their referral code is **not valid** on client forms.
3. When Form C is approved in Tri-OP, **we send you `realtor.inducted`** (it carries your `tripay_realtor_ref`). You activate them for earning.
4. You answer with **`associate.created`** (`tripay_realtor_ref`, `referral_code`). Tri-OP then marks them as an Associate and their referral code starts working on the website form.
5. Later changes (level, inactive, exited): send `realtor.stage_changed`.

**How to sign an event.** Send header `x-tripay-timestamp` (seconds) and `x-tripay-signature`, which is the HMAC-SHA256 of `timestamp + "." + exact body text` using the webhook secret, in hex. Use a new `event_id` for each event and the same one when you retry. Code examples are in the full API document.

Full reference: **Tri-OP-API-Documentation.pdf**.
