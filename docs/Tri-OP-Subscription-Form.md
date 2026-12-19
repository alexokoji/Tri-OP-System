---
title: "The Subscription Form: Website and Tri-OP"
subtitle: "Triconna Real Estate"
---

# One form, two places

The subscription form on `triconna.com/subscribe` and the **Subscription form** in Tri-OP collect the same answers and save them in the same place: the client's record. The sales team, Customer Experience and Tri-Pay all see the same thing.

| Who fills it | Where |
|---|---|
| A client buying by themselves | the website form (after entering their inspection code) |
| A client a sales officer is selling to | Tri-OP: **New client**, or **Fill in subscription form** on the client's page. Tri-OP asks for the form to be completed when a sale is made |

# What the website form sends (already supported, nothing to change)

The form posts to `POST /api/v1/clients`, then the photo and ID to `POST /api/v1/clients/{id}/photo` and `/identity-document`.

| On the form | Field sent |
|---|---|
| Title, full name, date of birth, nationality, state of origin | `title`, `name`, `date_of_birth`, `nationality`, `state_of_origin` |
| Email, mobile, alternate phone, permanent address | `email`, `phone`, `alternate_phone`, `address` |
| Gender, marital status | `gender` (Male/Female is accepted in either case), `marital_status` |
| Employer, occupation | `employer`, `occupation` |
| Maiden name, mailing address, designation, work telephone | `extra.maiden_name`, `extra.mailing_address`, `extra.designation`, `extra.work_phone` |
| Next of kin | `next_of_kin` (`name`, `relationship`, `phone`, `email`, `address`) |
| Purpose of purchase | `extra.purpose_of_purchase` |
| Refund bank account | `extra.refund_bank`, `extra.refund_account_number`, `extra.refund_account_name` |
| ID type and number | `id_type`, `id_number` (or `nin`) |
| Referral code | `referral_code` (an invalid code stops the form with a 400) |
| Terms and signature | `terms_accepted`, `signature_name` |
| Inspection code | `inspection_code` |
| Plots chosen | `plot_ids` (Tri-OP plot ids) |

If a chosen plot has been taken, Tri-OP answers **409** with `{ "error": "plots_taken", "takenIds": [...] }` so the page can send the visitor back to the plot map.

# What Tri-Pay reads

`GET /api/v1/clients/{id}` (key scope `clients:read`) and `GET /api/v1/inspection-codes/{code}` both return the whole form: `profile`, `referral`, `form` (`source`, `terms_accepted`, `signature_name`, `signed_on`, `extra`) and the `registration` checklist. Identification numbers are always masked.

# From "Continue to payment" to Tri-Pay

1. The visitor finishes the form. The site sends it to Tri-OP and receives `client_id`, `subscription_id` and `checkout_url` (the Tri-Pay address with the subscription in it).
2. The site sends the visitor to `checkout_url`.
3. Tri-Pay asks Tri-OP for everything it needs with `GET /api/v1/subscriptions/{subscription_id}`. The answer has `client_id`, the person's details, `form` (all the answers), the chosen plots with their prices, the referral, the estate and `registration`.
4. Tri-Pay can read the client alone at any time with `GET /api/v1/clients/{client_id}`.

Nothing more is needed on the Tri-OP side. What remains is for the website developer to send the visitor to `checkout_url`, and for the Tri-Pay developer to read the subscription as above.

# Selling inside Tri-OP

Converting a lead to a sale (or selling to a client) first checks the client's subscription form. If it is not complete, the form opens. Once it is saved and complete, the sale form opens. If the form was already filled in, the sale form opens straight away.

# Realtors who sign up in Tri-Pay

Tri-Pay sends `realtor.registered` (see the Tri-Pay contract) to Tri-OP's webhook address. Tri-OP records the realtor and they go through onboarding in Tri-OP. When Form C is approved, Tri-OP sends `realtor.inducted` (with `tripay_realtor_ref`) and Tri-Pay answers `associate.created`; only then is their referral code valid on client forms and are they inducted. The webhook address, company code, webhook secret, referral check address and keys are all kept in the Admin Console under Integrations, Tri-Pay connection.
