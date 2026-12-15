---
title: "Putting a Tri-OP Form on a Website Page"
subtitle: "How to build a form in Tri-OP, paste it into any page, and see what comes back · Triconna Real Estate · 15 December 2026"
---

# 1. What this gives you

You build the form **once, inside Tri-OP**. Tri-OP gives you a short piece of code. You paste it into the web page where the form should appear. The form shows on that page, the visitor fills it in and presses Submit **on the same page**, and everything they send arrives in Tri-OP: as a **lead in Sales & CRM**, with the answers kept in the form's **Responses** list.

* No programming is needed to build or change the form. If Triconna changes a question later, every page that has the code shows the new question by itself. Nobody has to touch the website again.
* It works on any website, including pages hosted separately from each other. One form per estate page is the normal way to use it.
* No password or API key is placed on the page.

![A Tri-OP form shown on another website's page (the page's own font is used, and the button colour was set by the page).](images/embedded-form.png){width=60%}

# 2. Build the form in Tri-OP (Triconna staff)

1. Open **Forms** (every area has a Forms tab, and there is one page that lists all forms) and press **New Form**.
2. Give the form a **name**. **Name it after the estate**, for example *Achievers Estate enquiry*. The name is saved on every lead the form creates (as the lead's *campaign*), so Triconna can see which estate page a lead came from.
3. Choose the starting point **Lead enquiry (creates a lead)**. It already has the usual questions: full name, phone number, email, where they live, ready for inspection now, and budget. Add, remove, reorder or reword questions as you like.
4. For each question, **Use this answer as** says where the answer goes on the lead: name, phone, email, budget, estate of interest, location, or ready for inspection. A lead needs a name and a phone number or an email. Questions that are not linked to a lead field are not lost: they are kept in the form's **Responses**.
5. Questions can be hidden until an earlier answer makes them relevant (for example, ask for a preferred inspection date only if the person answers *Yes* to "ready for inspection now").
6. Press **Publish**. A form that is not published shows nothing on the website.

# 3. Get the code and paste it

1. On the published form's page, find the card **Put This Form On A Website**.
2. Press **Copy Code**. It looks like this (the form code is different for every form):

```html
<div data-triop-form="6925d6234dc0"></div>
<script src="https://ops.triconna.com/embed/triop-form.js" async></script>
```

3. Paste it into the web page where the form should appear. Use whatever lets that page take HTML: a **Custom HTML** or **Embed code** block in a page builder, or the page's HTML.
4. Open the page. The form is there. Send a test answer and check it arrives (section 5).

**The page does not allow scripts?** Some website builders refuse code that contains a `<script>` line. In the same card, open **The page does not allow scripts? Use a frame instead**, copy that code instead and paste it in the same way:

```html
<iframe src="https://ops.triconna.com/embed/form.html?f=6925d6234dc0"
        style="width:100%;height:800px;border:0" title="Enquiry form"></iframe>
```

The frame has a fixed height (800 here). Raise the number if the form is long and shows a scroll bar.

**Want to see the form on its own first?** Press **Try It On A Blank Page** in the same card.

# 4. Making it look right (website builder)

* The form uses the page's **own font** and fits the width of the space it is pasted into (up to about 640 pixels wide).
* To match the page's colours, add this to the page's CSS (or put it in a `style` attribute on the `<div>` line of the code). All of these are optional:

```css
[data-triop-form] {
  --triop-accent: #0b5fff;   /* button, focus outline, ticks */
  --triop-text:   #14231a;   /* text colour */
  --triop-border: #c8d3cb;   /* borders of the boxes */
  --triop-bg:     #ffffff;   /* background of the boxes */
  --triop-radius: 10px;      /* roundness of boxes and button */
}
```

* The frame version keeps Tri-OP's own green and cannot be restyled from the page.
* If the page already has a Meta Pixel, the form's own pixel setting (in the form builder, **After Sending & Tracking**) can stay off. If the form has one switched on, it is loaded on the page when the form is shown.
* **For developers:** when someone submits successfully, the form's `<div>` fires a browser event named `triop-form-submitted` (with `detail.form` set to the form code). It can be used for the page's own analytics:

```js
document.addEventListener('triop-form-submitted', e => console.log('Form sent:', e.detail.form));
```

# 5. What happens when someone submits

| Where | What you see |
|---|---|
| **The page** | The form is replaced by the form's thank-you message (set in the builder). If a redirect is set (section 6) the visitor is sent on after a few seconds, and a **Continue** link is shown in the meantime |
| **Sales & CRM → Leads** | A new lead. Source *Website form*, campaign = the form's name, and the name, phone, email and so on from the answers. The lead is assigned to a sales executive as usual, who is notified. A person who is already in the system (same phone number or email) is recognised, not duplicated |
| **The form's Responses** | Every answer, including the ones not linked to a lead field |
| **Notifications** | The form's creator and anyone chosen in the form's settings are told |

If the visitor leaves a required question empty or gives an invalid phone number or email, the form says which one and stays on the page.

# 6. Sending the visitor to WhatsApp afterwards

In the form's **After Sending & Tracking** card, press **Redirect**, choose **A web link**, and enter a WhatsApp chat link:

`https://wa.me/234XXXXXXXXXX?text=Hello%20Triconna%2C%20I%20just%20enquired%20about%20Achievers%20Estate`

* Replace `234XXXXXXXXXX` with Triconna's WhatsApp number **in international form, without the + or spaces** (for example `2348012345678`).
* After `?text=` goes the first message that appears ready to send. Spaces are written as `%20`. The same message is shown to everyone who submits this form, so write one that suits the estate.
* Choose how many seconds the visitor sees the thank-you message first. On a phone the link opens WhatsApp. On a computer it opens WhatsApp Web.
* The same setting also accepts a WhatsApp **group** link, a booking page, or a file such as a brochure (PDF).
* Different answers can send people to different places (**Answer Rule**): for example people who answer *Yes* to "ready for inspection" go to the booking page and everyone else goes to WhatsApp.

# 7. If something does not work

| What you see | What to check |
|---|---|
| Nothing appears where the form should be | The code was pasted as text and not as HTML (use the Custom HTML or Embed block). Or the page blocks scripts: use the frame code |
| "This form is not available." | The form is a draft or was deleted. Open it in Tri-OP and press **Publish** |
| "This form is no longer accepting responses." | The form was closed. Press **Reopen** in Tri-OP |
| "The form could not be loaded." | The visitor's connection, or the address in the code was changed. Copy the code again from Tri-OP |
| A question says it is required | The visitor skipped it. This is normal |
| "Too many submissions; try again in a minute" | The same internet connection sent more than 20 forms in a minute. It clears by itself |
| The lead did not appear | Check the form's **Each response** setting in Tri-OP says *Create a lead in Sales & CRM*, and that a question is linked to **Name** and one to **Phone** or **Email**. Check **Responses** to see whether the answer arrived |

# 8. Checklist

- [ ] Form named after the estate
- [ ] Questions linked to the lead fields (name, and phone or email)
- [ ] Thank-you message written
- [ ] WhatsApp redirect set, if wanted
- [ ] Form **published**
- [ ] Code copied and pasted into the estate's page
- [ ] A test answer sent, and the lead and the response seen in Tri-OP
