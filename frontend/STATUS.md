# What is connected, and what is not

Every module's screens read from and save to the backend API. The items below keep their screen, but the backend does not support them yet. Each shows a short "not connected yet" note on the page, or its button says so, and nothing pretends to save. When the backend gains support, the screen needs only its loader and action (see [CONNECTING.md](CONNECTING.md)).

| Module | Not connected yet |
|---|---|
| Property inventory | Title-document tracking; booking site inspections; uploading a survey plan and placing plots on it |
| Sales and CRM | Sale transfer, restructure and revoke requests; bulk delete of leads; a separate phone-call log type |
| Finance | Invoices; budgets; commission "submit for approval" (approved in Tri-Pay); the collections follow-up log and "Remind"; attaching a quote to a requisition |
| Accounting | Payables (vendors and bills); bank statement import and matching; tax remittances; fixed assets; consolidated statements across companies; "Request reopen" of a closed period |
| Realtors | "Promote to Maverick" (levels come from Tri-Pay); the home address on Form A is accepted but not saved |
| HR | Exit access control (HR-08); biometric log import |
| Tasks and projects | Facility requests (OPS-15); site costs and site photos on estate-development projects; the timeline does not show the critical path |
| Customer experience, performance, reports | Appraisals (PRF-03); the executive digest; adding a figures row on a report |
| Team chat | Do not disturb; sharing a client or a sale into a conversation (tasks, tickets and leads can be shared) |
| Learning | Paper exam scores and importing past results; assigning books to individual people and their summaries; sending session reminders by hand (the server reminds invitees the day before) |
| Admin console | Editing document templates and the register of issued documents; verifying a document code (there is no server-side register); lookup lists; scheduled reports; numbering sequences; API tokens and secret rotation; the second-approval amount, follow-up hours, VAT, WHT and commission rates (shown read-only); data administration (recycle bin, backup and restore, client import, merging duplicate clients, Slack import, migration importers) |

## Behaviour that differs from the prototype

- Realtors reach the "Entry", "Onboarding" and "Ready for induction" stages only by completing their checklist, not by dragging on the board.
- Learning: programme dates come from the quarter; the assignment "Kind" field and the reading-list summary field are gone (nowhere to store them); a training session is cancelled rather than deleted.
- Sales executives see every client but only their own sales, so a client's page can say "No purchases yet" when the sales belong to a colleague.
- Data shown comes from the server at the time a page opens. A change another person makes appears after a reload (chat refreshes itself every few seconds).
