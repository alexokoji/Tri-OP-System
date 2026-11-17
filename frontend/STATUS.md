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
- **WhatsApp, Google Drive and Zoho Meeting (and Google Meet)** are built against the providers' documented formats and tested against stand-in servers, not the live services. `docs/channels.md` lists the one real test message and reply to send per provider before relying on them. Calls are voice and video through one Zoho Meeting (or Google Meet) link, not in-app audio or video. The Zoho Meeting API route is built to Zoho's documentation and has not been tried against the live service; saved meeting room links need no set-up. Twilio template approval is read from its Content API where available; otherwise an admin records the decision by hand.
- **Email and SMS** providers have not been verified against live services.
- **Phones:** the interface works at phone width (a crawl of 466 pages for six roles shows no page scrolling sideways) and installs as a web app; it has not been tried on physical devices.

## Behaviour that differs from the prototype

- Realtors reach the "Entry", "Onboarding" and "Ready for induction" stages only by completing their checklist, not by dragging on the board.
- Learning: programme dates come from the quarter; the assignment "Kind" field and the reading-list summary field changed (the summary is entered when a book is finished); a training session is cancelled rather than deleted.
- Sales executives see every client but only their own sales, so a client's page can say "No purchases yet" when the sales belong to a colleague. Only the Sales Manager can delete leads and clients.
- Data shown comes from the server when a page opens. A change another person makes appears after a reload (chat refreshes itself every few seconds).

- **Document viewer:** PDFs, pictures, text, CSV, audio and video open in the page. Word, Excel and PowerPoint files cannot be shown by a browser, so the viewer offers the download for them.
- **Estates and plots:** a plot or estate that was never used can be deleted; one with a sale, reservation, title, inspection or status history is kept for the record (close the estate, or withhold or revoke the plot), because those records belong to clients and the books. Price and size of a sold plot are fixed.
- **Client identification:** the NIN and the other ID number are stored encrypted and shown masked; the full values are shown only to people who may edit clients, and each view is written to the audit log.
- **Photos and certificates:** a client's passport photo and a scan of their NIN slip, and an employee's photograph and the certificate behind each professional certification, are uploaded from the record's own page and opened in the document viewer. Pictures show for people allowed to see the record (a client's photo and NIN document follow the client's access; an employee's photograph is visible company-wide, certificates only to HR and the person). Only people who may edit the record can upload, replace or remove.
- **Employee profile:** each person has a full page (`#/hr/employee/<id>`) with biodata, next of kin, emergency contact, medical (blood group, genotype, allergies and so on, kept encrypted and visible only to HR and executives), education, professional certifications, work history, skills, referees and free-form extra details. Employees cannot yet edit their own profile; HR does it for them.
- **Private messages from HR:** an announcement can go to everyone, one department, or named people. A private message is visible only to its recipients and its sender, appears in the recipients' notifications, and its read receipts are visible only to the sender. Only people with an active login can receive one. Announcements to everyone are still posted to the Announcements channel in Tri-Connect; department and private ones are not.
- **Plot size classes:** a plot is Mini (smaller than the company's standard range), Standard (inside it, ends included) or Premium (larger). The range is set in Settings > Plot sizes (450 to 465 sqm until changed) and applies to every plot at once. Mini Plots and Premium Plots filters sit beside the status filters on the estate plot map and on the All plots tab.
- **Lead form:** asks for the person's location and whether they are ready for an inspection now (Yes or No); both are kept on the lead. Leads created before this change show no answer.
- **TARP Realtors tab:** a Realtors tab sits right after Pipeline with every realtor, filters for level (Associate, Maverick, Not Yet Inducted), stage and source, and a CSV import for existing realtors (TARP admin only). Imported people arrive at their real stage and level with their checklist ticked; nobody is sent to Tri-Pay and no one is notified.
- **Forms:** "Form A Links" is now "Form Links". The Form Builder makes forms for any area (Forms tab in Sales & CRM, Customer Experience, HR, Property Inventory, Tasks & Projects, Learning, Tri-Pay, Performance, and in Form Links for the TARP network). Forms have no file-upload question yet.
- **Payroll:** a payroll is a draft that HR edits (allowances and deductions), sends for approval (Finance review, then Executive), and can export only once approved. The export is the approved figures. Reopening an approved payroll cancels the approval.
- **Staff:** logins added by an administrator appear in HR under "Awaiting Employee Record" until HR creates or links a record. Removing staff needs approval (Operations Director, then Executive); the record is kept under "Removed Staff" and the login is switched off.
- **Documents:** upload files and share them with departments (and the teams under them), named people or everyone. Delete hides a document for everyone; the file and record are kept.
- **Directory:** "Directory" sits at the top of the Tri-Connect channel list and opens a pop-up of everyone (search, department filter). Pressing a person opens their details in a side drawer with Message and Call. Call opens a one-to-one conversation and starts the call flow.
- **Integration API and webhooks:** see `docs/integration-api.md`. Webhook delivery runs on the scheduler (about once a minute). Tri-Pay's own signed event contract is unchanged.
- **Deletes:** announcements and messages, HR vault documents, public holidays, departments (only when empty), TARP campaigns (only when no realtor came through them), clients (from the Customer Experience page too), forms and their responses, documents, payroll lines, API keys and webhooks can be deleted. Records that matter are hidden, not erased.
- **Inspection codes and the website:** every inspection has its own code (INS-XXXX-XXXX), sent by SMS and email, and shown in the Inspections tab (Resend Code). The website and Tri-Pay open a code through the Integration API to get the person, what they chose, their history and whether they have inspected. A purchase from Tri-Pay needs a completed inspection (Settings > Sales and reservations can relax it). See `docs/integration-guide.md`. SMS and email go out through the configured providers (test mode just logs them); the website's exact form field names are still to be confirmed with its developer.
- **Estate website content:** each estate carries a description, promotion, inspection days, title document, initial deposit, a gallery and a hidden/shown switch, entered once in Property Inventory and fed to the site through the API.
