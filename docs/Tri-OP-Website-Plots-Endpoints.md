---
title: "Tri-OP for the Website: Plots and Chosen Plots"
subtitle: "Guide for the website developer · Triconna Real Estate · 15 December 2026"
---

# 1. The short answers

| You asked | Answer |
|---|---|
| **The plot-list endpoint** | `GET https://ops.triconna.com/api/v1/plots` (add `?estate_id=…&status=available`) |
| **The field for a chosen plot** | **`plot_ids`**: a list of plot `id` values taken from the plot list. It goes in the inspection booking (`POST /api/v1/inspections`) and in the `inspection` block of the client form (`POST /api/v1/clients`) |
| **Where the chosen plots come back** | `data.chosen_plots` in `GET /api/v1/inspection-codes/{code}` |

**Connection details**

| | |
|---|---|
| **Tri-OP address** | `https://ops.triconna.com` |
| **API base** | `https://ops.triconna.com/api/v1` |
| **Your key goes in this header** | `Authorization: Bearer YOUR_API_KEY` |
| **Permissions the key needs** | `inventory:read` (plots), `inspections:write` (booking), `clients:write` (client form) |

Triconna gives you `YOUR_API_KEY`. **Keep the key on a server.** Anything in a web page's own JavaScript can be read by visitors.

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

(The real answer has more fields: prices, payment plans, pictures. They are all in the main **Tri-OP Integration API** document.)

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

# 3. What to ask Triconna for

| Need | Ask for |
|---|---|
| API key, with the permissions in section 1 | Triconna creates it in the Tri-OP admin console and sends it to you once |
| Estate ids | You can read them yourself from `GET /api/v1/estates` |

Everything else in the API (webhooks, purchases, the full list of fields) is in the main **Tri-OP Integration API** document.
