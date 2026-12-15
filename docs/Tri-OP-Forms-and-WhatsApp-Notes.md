---
title: "Tri-OP Forms and WhatsApp: Notes for Triconna"
subtitle: "Internal notes, not for the website developer · 15 December 2026"
---

# Purpose

Notes for deciding how the website's forms and WhatsApp should connect to Tri-OP. Everything about forms below was tried against a running Tri-OP: a form was built, submitted from a different website address, and the lead appeared in the CRM. (Where this section says "section 2.3" it means the plot field `plot_ids` in the website guide.)

# 1. Forms: three ways to connect them

Tri-OP has a **form builder** (any questions, a public link for each form, a list of responses). A form can **create a lead in Sales & CRM** the moment it is submitted. Everything below was tried against a running Tri-OP: a form was built, submitted from a different website address, and the lead appeared in the CRM.

## 1.1 What a submitted form does

* A lead is created in Sales & CRM. Its **source** is `website` and its **campaign** is the **form's title**, so name each form after the estate (for example "Achievers Estate enquiry") and Triconna can see which page the lead came from.
* A person already in the system (same phone number or email) is matched, not duplicated.
* Each question can be tied to a lead field: **name, phone, email, budget, estate of interest, location, ready for inspection**. Questions that are not tied to a lead field are kept with the submission in the form's **Responses** list in Tri-OP.
* The submission is kept whatever happens, and the team is notified.

## 1.2 Way 1: build the form in Tri-OP and embed it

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

## 1.3 Way 2: your own form, sent to Tri-OP's public form address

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

## 1.4 Way 3: a Google Apps Script (or any server) calling the API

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

Call it from the script's form-submit trigger. A phone number or an email is required with the name. Use this key permission: `leads:write`. For **booking an inspection** use `POST /api/v1/inspections` from the same kind of server-side script, with the key permission `inspections:write`: it returns the inspection code to show (the website guide, section 2.3).

## 1.5 Which one to use

| | Embed (1.2) | Public address (1.3) | Script and key (1.4) |
|---|---|---|---|
| Needs an API key | no | no | **yes**, kept on a server |
| Needs code on the page | an iframe | a small form and one fetch | a script |
| Looks like the website | no, Tri-OP's look | **yes** | yes |
| Questions changed by Triconna later | **yes**, no website change | partly: new questions need a field on your form | no |
| Gives back an inspection code | no | no | **yes** (when booking an inspection) |
| Best for | an enquiry form on each estate page | the same, with the website's own design | the inspection booking, and forms that already exist |

**Suggested setup:** an enquiry form per estate built in Tri-OP and embedded (1.2) or posted to (1.3); the **inspection booking and client form** go through the API (1.4), because they must return the inspection code.

# 2. WhatsApp after the form

After a visitor submits a form, Tri-OP can send them straight to a WhatsApp chat with Triconna.

* **With a Tri-OP form,** Triconna sets the form's "after submit" link to a WhatsApp link. The submit answer then contains it as `redirect.url` (shown in section 1.3), and the embedded form sends the visitor there by itself.
* **With your own form,** read `redirect` from the answer as in the JavaScript above, or build the link yourself.

A WhatsApp link looks like this:

`https://wa.me/234XXXXXXXXXX?text=Hello%20Triconna%2C%20I%20just%20enquired%20about%20Achievers%20Estate`

* The number is written **in international form without the `+` or spaces** (`2348012345678`). Triconna gives you the customer-service number.
* `text=` is the first message that appears ready to send. It must be URL-encoded. The text set in a Tri-OP form is the same for everyone. A form you build yourself can put the visitor's name and estate into it.
* The link opens WhatsApp on a phone, and WhatsApp Web on a computer.

# 3. What Tri-OP does with WhatsApp messages today

* Tri-OP has a WhatsApp channel (Meta's WhatsApp Cloud API or Twilio). Replies from someone who is **already a client or a realtor** are logged on their record and the team is told.
* A message from someone who is **only a lead** is stored in the WhatsApp inbox as "unmatched". Staff have to assign it by hand. It does **not** reach the lead's record by itself. Getting what people type on WhatsApp into the lead's record would need new work.
* The ordinary **WhatsApp Business app on a phone** sends nothing to Tri-OP. Only a number connected through the Cloud API or Twilio can.
* WhatsApp needs settings on the server and a webhook registered with Meta. I have not checked whether the live server has them.

# 4. To decide

1. Which number and provider does customer service use for WhatsApp?
2. How much should reach the CRM: every message logged on the lead; or also a bot that asks the questions and fills in the lead's details?
3. Embed Tri-OP forms (1.2), post from the website's own forms (1.3), or both?
