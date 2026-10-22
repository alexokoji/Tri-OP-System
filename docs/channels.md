# WhatsApp, Google Drive links and calls

Chosen by environment variables, like email and SMS (see `files-email-sms.md`). Secrets live only in the server's environment.

## WhatsApp Business — `WHATSAPP_DRIVER`

| Driver | Use it for | Settings |
|---|---|---|
| `memory` | Demo mode (the default when `DEMO_MODE=true`) and tests. Messages are kept in the process, templates approve at once. | none |
| `log` | Writes a line to the log (the default outside demo mode). | none |
| `meta` | WhatsApp Cloud API | `WHATSAPP_META_TOKEN`, `WHATSAPP_META_PHONE_NUMBER_ID`, `WHATSAPP_META_WABA_ID`, `WHATSAPP_META_APP_SECRET` (signs webhooks), `WHATSAPP_META_VERIFY_TOKEN`; optional `WHATSAPP_META_GRAPH_URL` |
| `twilio` | Twilio WhatsApp | `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` (or `WHATSAPP_TWILIO_*`), `WHATSAPP_TWILIO_FROM` (the WhatsApp number) |

`PUBLIC_BASE_URL` is the server's public address: it is shown on the Integrations tab and is part of Twilio's signature check.

### Webhooks (set these in Meta or Twilio)

* Meta: `https://<server>/integrations/whatsapp/meta?company=<code>` (GET answers the address check with the verify token; POST is checked with `X-Hub-Signature-256`).
* Twilio: `https://<server>/integrations/whatsapp/twilio?company=<code>` (checked with `X-Twilio-Signature`).
* `company` is optional when only one company has the number. Replies are matched to a client, realtor or staff member by phone number; a reply nobody matches is kept under Admin, Integrations and can be attached to a client.
* With the `memory` and `log` drivers the webhooks use stand-in secrets (`dev-whatsapp-app-secret`, `dev-whatsapp-twilio-token`, `dev-whatsapp-verify-token`).

### Rules

* A business may start a conversation only with a template the provider approved. Free text is allowed for 24 hours after the person's last reply. The server refuses a free-text send outside that window.
* Templates are written with named merge fields (`{{name}}`), numbered for the provider. Create, submit for approval, check the provider's answer or record the decision under Admin, Integrations. Staff alerts to people who have not written in 24 hours use the approved template named `notification_alert` (fields `title`, `detail`).
* Delivery uses the same queue, retries (1, 5, 30, 120 minutes) and `dead` state as email and SMS. A number that is not on WhatsApp is remembered and not tried again. A person who writes STOP is opted out (START opts back in); staff can also record it on the record, and the opt-out list is on the Integrations tab.
* Every message and reply is logged on the client (as a WhatsApp interaction) or the realtor. Realtor bulk messages use `POST /channels/whatsapp/realtors/bulk`.
* Staff choose WhatsApp in Profile, Notification preferences. Critical alerts always come by email whatever is saved.

Not checked against the live services: the Meta and Twilio adapters were exercised against stand-in servers that follow their documented request formats. Send one test message (Admin, Integrations) and one real reply through each provider before relying on it.

## Google Drive links — `GOOGLE_SERVICE_ACCOUNT_JSON`

Links to Drive files and folders can be attached to a client, plot, sale, employee document, project or ticket (`/linked-documents`). Without credentials only the shape of the link is checked (https, `drive.google.com` or `docs.google.com`, a file or folder id). With `GOOGLE_SERVICE_ACCOUNT_JSON` (the key, plain or base64; or `GOOGLE_SERVICE_ACCOUNT_FILE`) each link is checked in Drive when it is added and the file's name and type are stored; share the files or a parent folder with the service account's address (Viewer is enough). Adding, opening and removing a link are audited.

## Calls in chat — Google Meet

"Call" in a conversation shares a Meet link as a call card; people join with one click and the end of the call is written into the conversation. With `GOOGLE_SERVICE_ACCOUNT_JSON` and `GOOGLE_DELEGATED_USER` (a user the service account may act for, through domain-wide delegation; optional `GOOGLE_CALENDAR_ID`) the server makes the Meet link through the Calendar API. Without them, Meet opens in a new tab and the caller pastes the link back.

Test hooks: `GOOGLE_TOKEN_URL`, `GOOGLE_DRIVE_API_URL`, `GOOGLE_CALENDAR_API_URL` point the adapters at a stand-in server.
