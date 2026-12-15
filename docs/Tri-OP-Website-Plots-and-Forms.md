---
title: "Tri-OP for the Website: Plots, Forms and WhatsApp"
subtitle: "Guide for the website developer · Triconna Real Estate · 15 December 2026"
---

# 1. The short answers

| You asked | Answer |
|---|---|
| **The plot-list endpoint** | `GET https://ops.triconna.com/api/v1/plots` (add `?estate_id=…&status=available`) |
| **The field for a chosen plot** | **`plot_ids`**: a list of plot `id` values taken from the plot list. It goes in the inspection booking (`POST /api/v1/inspections`) and in the `inspection` block of the client form (`POST /api/v1/clients`) |
| **Where the chosen plots come back** | `data.chosen_plots` in `GET /api/v1/inspection-codes/{code}` |
| **Connect a form to Tri-OP** | Three ways that work today (section 3). The simplest needs no key and no code: build the form in Tri-OP and embed it |
| **After the form, open WhatsApp** | Yes. Tri-OP hands back a WhatsApp link to send the person to (section 4) |

**Connection details**

| | |
|---|---|
| **Tri-OP address** | `https://ops.triconna.com` |
| **API base** | `https://ops.triconna.com/api/v1` |
| **Your key goes in this header** | `Authorization: Bearer YOUR_API_KEY` |
| **Permissions the website key needs** | `inventory:read` (plots), `inspections:write` (booking), `clients:write` (client form), `leads:write` (leads) |

Triconna gives you `YOUR_API_KEY`. **Keep the key on a server** (for example a Google Apps Script or a small backend). Anything in a web page's own JavaScript can be read by visitors. The public form route in section 3 needs no key for exactly this reason.

# 2. Plots

## 2.1 Find the estate

Each estate has its own `id` and a short `code` (for example `ACH`). Call `GET /api/v1/estates` once and keep the `id` of the estate each page belongs to. The `id` and `code` are fixed, so you can store them on the page.

```bash
curl "https://ops.triconna.com/api/v1/estates" -H "Authorization: Bearer YOUR_API_KEY"
```

```json
{
  "data": [
    { "id": "c1b3297e-85d8-4426-9d9e-c67b8b9706ec", "code": "ACH", "name": "Achievers Estate", "plots_available": 19 }
  ]
}
```

(The real answer has more fields: prices, payment plans, pictures. Section 3 of the API documentation lists them.)

## 2.2 List the plots of an estate

```bash
curl "https://ops.triconna.com/api/v1/plots?estate_id=ESTATE_ID&status=available&page_size=50" \
  -H "Authorization: Bearer YOUR_API_KEY"
```

| Filter | Meaning |
|---|---|
| `estate_id` | only this estate's plots |
| `status` | `available` for plots that can be chosen. Others: `reserved`, `allocated`, `paid`, `documented`, `withheld`, `revoked` |
| `size_class` | `mini`, `standard` or `premium` |
| `min_price_kobo`, `max_price_kobo` | price range, in kobo (₦1 = 100 kobo) |
| `page`, `page_size` | paging. `page_size` is 25 by default and 200 at most. Keep asking for the next `page` while `has_more` is `true` |

```json
{
  "data": [
    {
      "id": "c8e4b844-36c9-4f65-b7be-10b5f5c8fdea",
      "plot_number": "A1",
      "block": "Block A",
      "size_sqm": 600,
      "price_kobo": 540000000,
      "status": "available",
      "title_type": "C of O",
      "estate_id": "c1b3297e-85d8-4426-9d9e-c67b8b9706ec",
      "estate_code": "ACH",
      "estate_name": "Achievers Estate",
      "size_class": "premium"
    }
  ],
  "standard_plot_sqm": { "min": 450, "max": 465 },
  "page": 1,
  "has_more": true
}
```

* **`id` is what identifies the plot.** Show `plot_number`, `block`, `size_sqm` and the price to the visitor, and keep the `id` behind each choice.
* Prices are in **kobo**: divide by 100 for naira (`540000000` is ₦5,400,000).
* One plot: `GET /api/v1/plots/{id}` (adds `survey_number`). Use it to check a plot is still `available` just before you send a booking.

## 2.3 Send the chosen plots

The field is **`plot_ids`**, a list of plot `id` values (up to 20). Every plot must belong to the estate being booked, or Tri-OP answers `400`.

```bash
curl -X POST "https://ops.triconna.com/api/v1/inspections" \
  -H "Authorization: Bearer YOUR_API_KEY" -H "Content-Type: application/json" \
  -H "Idempotency-Key: my-unique-id-001" \
  -d '{
    "name": "Ngozi Eze",
    "phone": "08031234567",
    "email": "ngozi@example.com",
    "estate_code": "ACH",
    "plot_ids": ["c8e4b844-36c9-4f65-b7be-10b5f5c8fdea", "e849dee4-5737-4dac-9a6d-4b29dafe81fb"],
    "preferred_date": "2026-12-28",
    "preferred_time": "11:00"
  }'
```

The answer carries the **inspection code** to show on the page:

```json
{ "data": { "inspection_id": "625f07cf-…", "inspection_code": "INS-RBWX-Y6EM", "code_sent": true } }
```

The same field is used when the client form books the inspection:

```json
{ "name": "Ngozi Eze", "phone": "08031234567",
  "inspection": { "estate_code": "ACH", "plot_ids": ["c8e4b844-…"], "preferred_date": "2026-12-28" } }
```

When the person later enters the code, `GET /api/v1/inspection-codes/{code}` returns the plots they chose in `data.chosen_plots`, with the person's details and the estate, so the next page can be filled in for them. Tri-Pay uses the same plot `id` as `plot_id` when it makes the purchase.

# 3. Forms: three ways to connect them

Tri-OP has a **form builder** (any questions, a public link for each form, a list of responses). A form can **create a lead in Sales & CRM** the moment it is submitted. Everything below was tried against a running Tri-OP: a form was built, submitted from a different website address, and the lead appeared in the CRM.

## 3.1 What a submitted form does

* A lead is created in Sales & CRM. Its **source** is `website` and its **campaign** is the **form's title**, so name each form after the estate (for example "Achievers Estate enquiry") and Triconna can see which page the lead came from.
* A person already in the system (same phone number or email) is matched, not duplicated.
* Each question can be tied to a lead field: **name, phone, email, budget, estate of interest, location, ready for inspection**. Questions that are not tied to a lead field are kept with the submission in the form's **Responses** list in Tri-OP.
* The submission is kept whatever happens, and the team is notified.

## 3.2 Way 1: build the form in Tri-OP and embed it

Triconna builds one form per estate in Tri-OP, publishes it, and gives you its link:

`https://ops.triconna.com/#/f/form/FORM_SLUG`

You put that link in an `<iframe>` (or an HTML block) on each estate's page:

```html
<iframe src="https://ops.triconna.com/#/f/form/FORM_SLUG"
        style="width:100%;height:760px;border:0" title="Enquiry form"></iframe>
```

* **No key and no code to write.** Triconna can change the questions later without touching the website.
* It works on any site, because the form lives on Tri-OP.
* The look is Tri-OP's own (Triconna green); it cannot take the website's colours. Set the iframe height so the whole form shows.
* This has not yet been tried inside a real page. Test it once on the first estate page before copying it to the others.

## 3.3 Way 2: your own form, sent to Tri-OP's public form address

If the website's form must keep its own design, post its answers to the form Tri-OP built. **No API key is needed**, and the address accepts requests from any website.

**Read the form's questions** (optional, to build the fields from it):

```bash
curl "https://ops.triconna.com/public/forms/FORM_SLUG"
```

```json
{ "closed": false, "title": "Achievers Estate enquiry", "submit_label": "Submit",
  "fields": [
    { "id": "full_name", "type": "text", "label": "Full name", "required": true },
    { "id": "phone_no", "type": "phone", "label": "Phone number", "required": true },
    { "id": "email_addr", "type": "email", "label": "Email" },
    { "id": "plots_wanted", "type": "select", "label": "Plot size you want", "options": ["450 sqm", "600 sqm"] } ] }
```

**Send an answer.** Each key in `answers` is a field `id` from the list above:

```bash
curl -X POST "https://ops.triconna.com/public/forms/FORM_SLUG/submit" \
  -H "Content-Type: application/json" \
  -d '{ "answers": { "full_name": "Test Visitor", "phone_no": "08031112222",
                     "email_addr": "v@example.com", "plots_wanted": "450 sqm" } }'
```

```json
{ "received": true,
  "message": "Thank you. We will chat with you on WhatsApp.",
  "redirect": { "url": "https://wa.me/2348000000000?text=Hello%20Triconna", "delay": 3 } }
```

In JavaScript:

```js
const r = await fetch('https://ops.triconna.com/public/forms/FORM_SLUG/submit', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ answers: { full_name, phone_no, email_addr } })
});
const out = await r.json();
if (!r.ok) showError(out.message);                  // for example "Full name: is required"
else if (out.redirect) setTimeout(() => location.href = out.redirect.url, out.redirect.delay * 1000);
```

* Question types: `text`, `textarea`, `email`, `phone`, `number`, `date`, `select`, `radio`, `checkboxes` (a list), `checkbox` (true or false). The answer must be one of the form's own options for `select`, `radio` and `checkboxes`.
* A wrong or missing answer returns `400` with a `message` in plain words (for example `Full name: is required`). Show it to the visitor.
* Anything not asked by the form is ignored. Questions hidden by the form's own rules are not asked.
* Spam guard: the request may also carry a top-level `"website"` value next to `answers`. Leave it out. A real visitor never fills it, so if you add a hidden input for it on your page and a robot fills that in, Tri-OP drops the submission silently. Each visitor address may send 20 forms a minute.

## 3.4 Way 3: a Google Apps Script (or any server) calling the API

This is for a form that already exists as a Google Form or Apps Script page and must stay. The script runs on Google's servers, so the API key stays hidden there.

```js
function sendToTriOp(name, phone, email, estateName) {
  const res = UrlFetchApp.fetch('https://ops.triconna.com/api/v1/leads', {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    headers: { Authorization: 'Bearer YOUR_API_KEY', 'Idempotency-Key': Utilities.getUuid() },
    payload: JSON.stringify({ name: name, phone: phone, email: email,
                              source: 'website', property_interest: estateName,
                              ready_for_inspection: true })
  });
  return JSON.parse(res.getContentText());        // { "data": { "id": "…", "is_duplicate": false } }
}
```

Call it from the script's form-submit trigger. A phone number or an email is required with the name. Use this key permission: `leads:write`. For **booking an inspection** use `POST /api/v1/inspections` from the same kind of server-side script, with the key permission `inspections:write`: it returns the inspection code to show (section 2.3).

## 3.5 Which one to use

| | Embed (3.2) | Public address (3.3) | Script and key (3.4) |
|---|---|---|---|
| Needs an API key | no | no | **yes**, kept on a server |
| Needs code on the page | an iframe | a small form and one fetch | a script |
| Looks like the website | no, Tri-OP's look | **yes** | yes |
| Questions changed by Triconna later | **yes**, no website change | partly: new questions need a field on your form | no |
| Gives back an inspection code | no | no | **yes** (when booking an inspection) |
| Best for | an enquiry form on each estate page | the same, with the website's own design | the inspection booking, and forms that already exist |

**Suggested setup:** an enquiry form per estate built in Tri-OP and embedded (3.2) or posted to (3.3); the **inspection booking and client form** go through the API (3.4), because they must return the inspection code.

# 4. WhatsApp after the form

After a visitor submits a form, Tri-OP can send them straight to a WhatsApp chat with Triconna.

* **With a Tri-OP form,** Triconna sets the form's "after submit" link to a WhatsApp link. The submit answer then contains it as `redirect.url` (shown in section 3.3), and the embedded form sends the visitor there by itself.
* **With your own form,** read `redirect` from the answer as in the JavaScript above, or build the link yourself.

A WhatsApp link looks like this:

`https://wa.me/234XXXXXXXXXX?text=Hello%20Triconna%2C%20I%20just%20enquired%20about%20Achievers%20Estate`

* The number is written **in international form without the `+` or spaces** (`2348012345678`). Triconna gives you the customer-service number.
* `text=` is the first message that appears ready to send. It must be URL-encoded. The text set in a Tri-OP form is the same for everyone. A form you build yourself can put the visitor's name and estate into it.
* The link opens WhatsApp on a phone, and WhatsApp Web on a computer.

What happens to the conversation on WhatsApp (and how information typed there reaches the CRM) is handled on Triconna's side of Tri-OP and is being planned separately. **Nothing on the website needs to change for it.**

# 5. What to ask Triconna for

| Need | Ask for |
|---|---|
| API key (one key, with the permissions in section 1) | Triconna creates it in the Tri-OP admin console and sends it to you once |
| One form per estate (Ways 1 and 2) | The form link (`FORM_SLUG`) for each estate page |
| WhatsApp customer-service number | The number in international form |
| Estate ids | You can read them yourself from `GET /api/v1/estates` |

Everything else in the API (webhooks, purchases, the full list of fields) is in the main **Tri-OP Integration API** document.
