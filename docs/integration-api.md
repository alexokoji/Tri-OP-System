# Tri-OP Integration API (v1) and webhooks

For the **Tri-Pay** developers and the **Triconna.com** (website) developers. This is the stable, versioned door into Tri-OP. It sits beside the signed Tri-Pay event contract (`integration-contract-tripay.md`), which stays as it is.

Two directions:

- **You ask Tri-OP** (the API): read estates, plots, prices, sales, clients, realtors; send leads and tickets.
- **Tri-OP tells you** (webhooks): a signed message to your web address whenever something changes, so you never have to poll.

## 1. API keys

An administrator makes a key in **Admin > Integrations > API Keys** and chooses what it may do. The key is shown **once**. Tri-OP keeps only a fingerprint, so a lost key is replaced, not recovered. A key can be given an expiry, edited, and revoked at once.

Send it on every request:

```
Authorization: Bearer triop_live_xxxxxxxxxxxxxxxxxxxxxxxx
```

(or `x-api-key: triop_live_…`). Keys belong to one company. Use HTTPS only.

| Permission (scope) | Lets the key |
|---|---|
| `inventory:read` | read estates, plots, prices, availability |
| `sales:read` | read sales, instalments, payments |
| `clients:read` | read clients |
| `realtors:read` | read realtors and their levels |
| `leads:write` | send leads |
| `tickets:write` | open support tickets |

Give each system its own key with the fewest scopes it needs (for example the website: `inventory:read`, `leads:write`; Tri-Pay: `inventory:read`, `sales:read`, `clients:read`, `realtors:read`).

## 2. Conventions

- Base path `/api/v1`. JSON in, JSON out. Money is **whole kobo** (integer). Dates and times are ISO 8601 (UTC).
- Lists answer `{ "data": [...], "page": 1, "has_more": true }`. Use `page` and `page_size` (up to 200).
- Errors: `401` missing, wrong, revoked or expired key; `403` the key lacks the permission; `404` not found; `400` the input is wrong (the message says what); `429` too many calls (300 a minute for each key; `X-RateLimit-Remaining` shows what is left).
- **Idempotency:** on `POST`, send `Idempotency-Key: <your unique string>`. Sending the same key again returns the first answer (with `Idempotent-Replay: true`) and creates nothing new. Use it for every write from a website form so a double click or a retry never makes two leads.

## 3. Reading

```
GET /api/v1/me                               who this key is, its permissions
GET /api/v1/estates                          ?status=active
GET /api/v1/estates/{id}                     with prices and payment plans
GET /api/v1/plots                            ?estate_id= &status=available &size_class=mini|standard|premium
                                             &min_price_kobo= &max_price_kobo= &page= &page_size=
GET /api/v1/plots/{id}
GET /api/v1/sales                            ?status= &client_id= &created_since=
GET /api/v1/sales/{id}                       with instalments and payments
GET /api/v1/clients                          ?phone= &q=
GET /api/v1/clients/{id}
GET /api/v1/realtors                         ?level=associate|maverick &stage=
```

A plot looks like:

```json
{ "id": "…", "plot_number": "B12", "block": "Block B", "size_sqm": 465, "size_class": "standard",
  "price_kobo": 450000000, "status": "available", "estate_id": "…", "estate_code": "SWG", "estate_name": "Swiss Garden" }
```

`size_class` follows the standard plot range set in Tri-OP (Admin > Settings > Plot sizes): below the range is `mini`, inside it `standard`, above it `premium`. The range is returned as `standard_plot_sqm` on the plots list.

Plot statuses: `available`, `reserved`, `allocated`, `paid`, `documented`, `withheld`, `revoked`. For a website, show `available` plots only.

## 4. Writing

```
POST /api/v1/leads      { "name", "phone", "email", "location", "ready_for_inspection": true,
                          "budget_kobo", "property_interest", "campaign", "source" }   → 201 { "data": { "id", "is_duplicate" } }
POST /api/v1/tickets    { "subject", "description", "requester_name", "requester_phone", "requester_email", "category" } → 201
```

A lead needs a name and a phone number or an email. A person already in the system is flagged `is_duplicate`; protected leads from realtors are respected.

## 5. Webhooks

Add a webhook in **Admin > Integrations > Webhooks**: a name, an `https://` address, and the events it wants (individual events, a group such as `plot.*`, or everything). Tri-OP shows the **signing secret once**. **Send Test** sends a test event straight away and shows what your server answered.

Events: `estate.created|updated|deleted|prices_synced`, `plot.created|updated|status_changed|deleted`, `lead.created|updated|stage_changed`, `client.created|updated`, `sale.created`, `reservation.created|released`, `ticket.created|status_changed`, `realtor.registered|stage_changed`, `form.submitted`, `webhook.test`.

Every call is `POST` with a JSON body:

```json
{ "id": "event id (same for every receiver of this event)", "type": "plot.status_changed",
  "created_at": "2027-03-01T09:30:00.000Z", "company": { "id": "…", "code": "TRC" },
  "data": { "entity": "plot", "id": "…", "action": "plot.status_changed",
            "current": { "plot_number": "B12", "status": "reserved", "size_sqm": 465, "size_class": "standard", "price_kobo": 450000000, "estate_code": "SWG" },
            "before": { }, "after": { } } }
```

`data.current` is the record as it is now (null for a deletion). `before` and `after` carry what changed where Tri-OP knows it.

Headers: `X-TriOP-Event`, `X-TriOP-Delivery` (unique per delivery), `X-TriOP-Timestamp` (unix seconds), `X-TriOP-Signature`.

### Check the signature (always)

The signature is the hex HMAC-SHA256, with your secret, of `"<timestamp>.<raw request body>"`. Reject anything older than five minutes. Use the **raw** body, before any JSON parsing.

Node:

```js
const crypto = require('crypto');
function verify(rawBody, headers, secret) {
  const ts = headers['x-triop-timestamp'];
  if (Math.abs(Date.now() / 1000 - Number(ts)) > 300) return false;
  const expected = crypto.createHmac('sha256', secret).update(`${ts}.${rawBody}`).digest('hex');
  return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(headers['x-triop-signature'] || ''));
}
```

PHP:

```php
$raw = file_get_contents('php://input');
$ts  = $_SERVER['HTTP_X_TRIOP_TIMESTAMP'];
$ok  = abs(time() - (int)$ts) <= 300
    && hash_equals(hash_hmac('sha256', $ts . '.' . $raw, $secret), $_SERVER['HTTP_X_TRIOP_SIGNATURE'] ?? '');
```

### Answer and retries

Answer with any `2xx` quickly (do the work afterwards). Anything else, or no answer within 10 seconds, counts as a failure: Tri-OP tries again after 10 s, 20 s, 40 s … up to an hour, **8 tries** in all, then marks the delivery failed. An endpoint that keeps failing (40 in a row) is switched off, with the reason shown. **Deliveries** shows every attempt, and **Try Again** resends one.

Because delivery is "at least once", you may receive the same event twice. Use the event `id` (or `X-TriOP-Delivery`) to ignore repeats, and make your handler safe to run twice.

Webhook addresses must be `https://` and publicly reachable. Addresses inside private networks (and cloud metadata addresses) are refused.

## 6. Which system does what

- **Tri-Pay** keeps the money: payments, receipts, plans, commissions. Tri-Pay sends Tri-OP signed events (see `integration-contract-tripay.md`) and reads sales, clients, realtors and plot status through this API (or listens to `sale.created`, `plot.status_changed`, `client.updated`).
- **Triconna.com** shows what is for sale and collects people: it reads `plots` and `estates`, sends `leads` (and `tickets`), and listens to `plot.status_changed` and `estate.prices_synced` to keep its pages current. Form builder forms made in Tri-OP also have their own public link and send `form.submitted`.
- Keep keys and secrets on your **server**, never in a web page or a mobile app.
