# Status of the web interface

Every module's screens read from and save to the Tri-OP API, and every requirement in the Developer Brief has its backend and its screen. This note records the limits that remain, and the behaviour that differs from the original prototype.

## Handled by Tri-Pay, by design (Brief section 8.1)

Client payments, proof and receipts; payment-plan templates and prices; realtor levels and the realtor portal; commission calculation and approval. Tri-OP receives these (webhooks and syncs), posts them to the ledger and shows the embedded screens. So "promote to Maverick" and commission approval happen in Tri-Pay, and the screens say so. A live "Sync from Tri-Pay" asks Tri-Pay to push the data (`estate.sync_requested`); the data arrives through the same inbound events the tests exercise.

## Known limits

- **Group consolidation** adds the companies together but does not eliminate balances between group companies. The demo has one company; a second is covered by the tests.
- **Reopening a closed period:** a request goes to the company executive only (an approval step names one role). The MD can still reopen directly.
- **Revoked logins:** switching off a leaver's access blocks sign-in and refresh. An access token already issued works until it expires.
- **Commissions on a revoked sale** are not cancelled automatically (the commissions table has no cancelled state); Finance is notified instead.
- **Finance exports** download as CSV, Excel and PDF from the browser and are not written to the audit log.
- **Invoices** have a PDF but are not emailed to the customer. The "New invoice" form takes one line; more are added in the invoice drawer.
- **PDFs** print the naira sign as "NGN" (the built-in PDF fonts lack the symbol). On screen it is the sign.
- **Chat:** do-not-disturb covers chat notifications. Slack import covers channels, not direct or group messages, and a manual person-mapping override exists in the API only.
- **Migration importers** (allocation database, payment tracker, TARP sheet) were built from the Brief's description of the columns. The real sheets may need column-name aliases added.
- **Restoring a backup** is an infrastructure operation, documented in `docs/data-backup-restore.md`. The company snapshot download holds records, not uploaded files.
- **Roles:** the super admin manages learning and sees programmes, sessions and reading lists but not individual results; the auditor does not read learning or performance scorecards. These follow the existing access tests.
- **Biometric devices:** the device log is imported from a file (CSV or Excel). Connecting hardware is outside the contract.
- **WhatsApp, Google Drive and Google Meet** are built against the providers' documented formats and tested against stand-in servers, not the live services. `docs/channels.md` lists the one real test message and reply to send per provider before relying on them. Calls are voice and video through one Google Meet link, not in-app audio or video. Twilio template approval is read from its Content API where available; otherwise an admin records the decision by hand.
- **Email and SMS** providers have not been verified against live services.
- **Phones:** the interface works at phone width (a crawl of 466 pages for six roles shows no page scrolling sideways) and installs as a web app; it has not been tried on physical devices.

## Behaviour that differs from the prototype

- Realtors reach the "Entry", "Onboarding" and "Ready for induction" stages only by completing their checklist, not by dragging on the board.
- Learning: programme dates come from the quarter; the assignment "Kind" field and the reading-list summary field changed (the summary is entered when a book is finished); a training session is cancelled rather than deleted.
- Sales executives see every client but only their own sales, so a client's page can say "No purchases yet" when the sales belong to a colleague. Only the Sales Manager can delete leads and clients.
- Data shown comes from the server when a page opens. A change another person makes appears after a reload (chat refreshes itself every few seconds).
