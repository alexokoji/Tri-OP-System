# File storage, email and SMS

All three are chosen by environment variables; nothing is stored in the database except which message was sent and how it went.
Secrets (keys, passwords) live only in the server's environment.

## Where uploaded files are kept — `STORAGE_DRIVER`

| Driver | Use it for | Settings |
|---|---|---|
| `local` (default) | Development, or one server with a permanent disk | `STORAGE_LOCAL_DIR` (default `./data/files`) |
| `s3` | Production. AWS S3, Cloudflare R2, DigitalOcean Spaces, Wasabi, MinIO | `S3_BUCKET`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`, `S3_REGION`; for anything but AWS also `S3_ENDPOINT` (path-style addressing is then used); `S3_SSE=true` asks the store to encrypt at rest |
| `memory` | Automated tests | none |

Render's and Vercel's disks are wiped on each deploy, so use `s3` there.

Other settings: `MAX_UPLOAD_MB` (default 15).

### How files work

1. `POST /files` (multipart form, field `file`) uploads and returns `{ id, ref: "file:<id>", download_url }`.
2. The record that should keep the file takes the `ref` in the field it already had for a file: task attachments (`file_ref`), HR documents (`file_ref`), offline payments (`proof_file`), learning materials and submissions (`url`), chat messages (`attachments: [{ file_id }]`).
3. `GET /files/:id/download` sends the file to anyone who may open the record it is attached to. Until a record takes it, only the uploader can see it. Files nobody takes within 24 hours are deleted.

Safeguards: the type is worked out from the file's contents and must agree with its extension; only PDF, PNG/JPEG/GIF/WebP, Word/Excel/PowerPoint, CSV, text and ZIP are accepted; programs, scripts, HTML and SVG are refused. Downloads carry `Content-Disposition: attachment` (images and PDFs can be shown in place with `?inline=1`), `X-Content-Type-Options: nosniff` and a sandboxing CSP. A checksum is checked on every download. HR document downloads are written to the audit log.

Not included: virus scanning (add a scanner call in `FilesService.upload`; ClamAV is the usual choice) and image thumbnails.

## Email — `EMAIL_DRIVER`

| Driver | Settings |
|---|---|
| `log` (default) | Writes a line to the server log instead of sending. Safe for demos. |
| `smtp` | `SMTP_HOST`, `SMTP_PORT` (587), `SMTP_USER`, `SMTP_PASS`, `SMTP_SECURE=true` for port 465. Works with Google Workspace, Microsoft 365, Zoho, Amazon SES, Mailgun, SendGrid and your own server. |
| `sendgrid` | `SENDGRID_API_KEY` |

Also: `EMAIL_FROM` (e.g. `Triconna <no-reply@triconna.com>`; per company override `settings.email_from`), `settings.email_reply_to`, `settings.public_base_url` (the "Open Tri-OP" button). Set up SPF/DKIM for the sending domain with your provider or mail will land in spam.

## SMS — `SMS_DRIVER`

| Driver | Settings |
|---|---|
| `log` (default) | Writes to the log. |
| `termii` | `TERMII_API_KEY`, optional `TERMII_CHANNEL` (`generic`, `dnd`, `whatsapp`) |
| `africastalking` | `AT_USERNAME`, `AT_API_KEY` (username `sandbox` uses their sandbox) |
| `twilio` | `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM` |

Also `SMS_SENDER_ID` (default `Triconna`; per company `settings.sms_sender_id`). Nigerian networks require a registered sender ID. The naira sign and curly quotes are swapped for plain characters so a message stays in the cheap 160-character encoding.

## What gets sent

* Everything already queued in `outbound_messages` (realtor bulk messages, client milestone notices) is delivered by the scheduler. WhatsApp rows are left alone.
* Staff notifications: critical ones go by email by default. Each person can choose, per kind of notification, email and/or SMS (`GET/PUT /notifications/preferences`, a `*` row covers everything, a longer prefix such as `task.` overrides it). SMS for critical notifications is off until the company sets `settings.sms_critical = true`. `settings.external_notifications = false` switches all email/SMS notifications off.
* Failures are retried after 1, 5, 30 and 120 minutes, and given up on after the fifth try (`dead`). Bad addresses and numbers and messages the provider refuses are not retried. Hard bounces, spam complaints and unsubscribes put the address on a suppression list.

## Checking it works (IT: `admin.manage_settings`)

* `GET /admin/messaging/status` — drivers, whether they have their credentials, queue counts.
* `POST /admin/messaging/test {channel, to}` — sends one message now and shows any error.
* `GET /admin/messaging/messages?status=failed` and `POST /admin/messaging/messages/:id/retry`.
* `GET/POST/DELETE /admin/messaging/suppressions`.

## Delivery reports (optional)

Point the provider's webhook at `https://<server>/integrations/messaging/events/<sendgrid|twilio|africastalking>?token=<MESSAGING_WEBHOOK_SECRET>` to mark messages `delivered` or `bounced`. The payload readers follow each provider's published format but have only been tested against sample payloads; check one real delivery report per provider before relying on them. Termii has no delivery-report reader yet.

## Verified and not verified

The AWS request signing matches AWS's published example signatures. The SendGrid, Termii, Africa's Talking, Twilio and SMTP adapters were exercised against stand-in servers that follow each provider's documented request format, not against the live services: send one test message through each provider you adopt (`POST /admin/messaging/test`) before relying on it.
