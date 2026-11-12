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

## Calls in chat — Zoho Meeting (Tri-Connect)

"Call" in a conversation starts a **Zoho Meeting** call and posts the join link in the conversation as a call card. People join with one click, and the end of the call is written into the conversation. The link comes from the first of these that applies:

1. **A link the person pastes** (with "Remember this as my meeting room" ticked, it is saved for next time).
2. **A meeting made through the Zoho Meeting API**, when the server has Zoho credentials: `ZOHO_CLIENT_ID`, `ZOHO_CLIENT_SECRET` and `ZOHO_REFRESH_TOKEN` (an OAuth client from the Zoho API console with the scopes `ZohoMeeting.meeting.CREATE` and `ZohoMeeting.meeting.DELETE`, and a refresh token for the account that will own the meetings). `ZOHO_DC` is the data centre (`com` by default; `eu`, `in`, `com.au`, `jp`, `ca`, `sa`). The organisation id and presenter are asked from Zoho the first time; set `ZOHO_MEETING_ZSOID` and `ZOHO_MEETING_PRESENTER` to skip that, and `ZOHO_MEETING_TIMEZONE` (default `Africa/Lagos`) for the meeting's time zone. The meeting is cancelled when the call is ended in the chat.
3. **The person's saved meeting room link** (Tri-Connect, "My meeting room"). This needs no server set-up at all: each person copies their Zoho Meeting room link once.
4. **A Google Meet link** made through Calendar, when `GOOGLE_SERVICE_ACCOUNT_JSON` and `GOOGLE_DELEGATED_USER` are set (older set-up, kept as a fallback).

If none of those exist, Zoho Meeting opens in a new tab and the person pastes the link back. Only `meeting.zoho.*` and `meet.google.com` links are accepted.

The Zoho adapter is built to Zoho's documented API and is tested against a stand-in server, **not the live service**. Before relying on it, send one real call from a test account and check that the link opens and that ending the call cancels the meeting in Zoho Meeting. Test hooks: `ZOHO_ACCOUNTS_URL`, `ZOHO_MEETING_API_URL`, `ZOHO_MEETING_START_URL`.

Test hooks: `GOOGLE_TOKEN_URL`, `GOOGLE_DRIVE_API_URL`, `GOOGLE_CALENDAR_API_URL` point the adapters at a stand-in server.
