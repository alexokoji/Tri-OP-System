# Customer Experience: what the CX team asked for, and where each request stands

Source: "Developer Request: CX Section of the Management System" (Jessica Elemuwa, Customer Experience). 21 requests in three groups.
Everything below is in Customer Experience unless it says otherwise. Roles: Customer Experience and Head of CX can log and change things;
Head of CX also changes the settings; Admin (super admin) can start and finish documentation.

## Must-have

| # | Request | Where it is |
|---|---|---|
| 1 | Upload the full client list from CSV, with payment status | Clients > **Upload Client List**. Reads name, phone, email, payment_status (active installment, completed, defaulting), plan, next_due_date, balance, plot, birthday, hni, residency, last_contact, product_interest, address. Shows what it would do (new, updated, skipped, with the reason per row) before anything is saved. A phone number already in the system updates that client. Completed clients are kept. Clients can be filtered by payment status, HNI, diaspora or local. |
| 2 | Match each active client's plan and due dates to the Tri-Pay schedule | Clients > **Check Against Tri-Pay**. Compares plan, next unpaid due date and balance from the list with the Tri-Pay schedule. Run it on a random sample after an upload, then on everyone. Differences are listed first with exactly what differs. |
| 3 | WhatsApp as a ticket channel | Done. Choose it when logging a ticket; filter and report by it. |
| 4 | Separate enquiry from complaint, with complaint types | Done. Each ticket is an enquiry or a complaint; a complaint says what it is about (flooding, repossession, payment discrepancy, change not communicated, other). The list is editable under Follow-up > Reminder Settings. The monthly report counts complaints by type and shows clients who complained more than once. |
| 5 | A resolution note is required to resolve a ticket | Already enforced; now also trimmed (spaces do not count) and shown on the ticket and on the client page. |
| 6 | Manual CSAT entry, with a required "why" on CSAT and NPS | Surveys & Notices > **Record score**, and on the client page. Records how it was collected (in person, WhatsApp, call), a one-line reason in the client's words, and a theme. It cannot be saved without the reason and the theme. The ticket-close CSAT and the NPS entry ask for the same. The milestone the NPS was asked at (allocation, documentation, payment) stays as it was, with the reason beside it. |
| 7 | Property change notice | When someone edits a plot a client has bought, or edits a client who has bought (and is not in CX), CX is alerted and the change is logged against the client. CX records when and how the client was told and who told them (client page, Follow-up tab). A change can also be recorded by hand. |

## Should-have

| # | Request | Where it is |
|---|---|---|
| 8 | One client profile page | Click a client's name. Payment plan, status and balance; conversations and last contact; HNI and diaspora or local tags; birthday; NIN and passport (only roles that can edit clients see identification); documentation status and pick-up; property changes with whether the client was told; open and past tickets and complaints; CSAT and NPS with reasons; reviews, wellness visits and product interest. |
| 9 | Notifications to CX | CX is alerted when a client falls behind on an installment, when a first payment arrives, when the final payment clears, and when a client is due for documentation. Each alert goes once. Tri-Pay's own views are not rebuilt. |
| 10 | Documentation tracker with a 2-week timer | Documentation tab. The clock starts at final payment, Admin is asked to begin, CX and Admin are both reminded at the half-way mark (day 7) and again if it runs late. CX sends the client a milestone update (done, remaining, due date) by SMS and email from the page. Property changes sit on the same record: the documents cannot be marked ready while a change is recorded and the client has not been told. Marking collected resolves the pick-up follow-up. Purchases that were already paid in full before this existed can have the clock started from the client page. |
| 11 | Interaction log | Client page > **Log Conversation**: date, type (call, visit, WhatsApp, email sent by hand, SMS, wellness visit, note), what was said, outcome. Wellness visits record booked, completed, video check-in or declined, with an optional product interest. A promise date is accepted for payments only. Pick-ups and other follow-ups are logged as "notified" and resolved when the client follows through; days open are shown, and the Follow-up tab lists them all. |
| 12 | Client fields | Birthday, HNI flag, diaspora or local tag (set by CX, filterable) and last contact date, which updates itself from the log. |
| 13 | Check-in reminder | CX is alerted when a client has not been spoken to for 6 months, 3 for HNI clients. Both periods are settings. The Follow-up tab lists everyone due. |
| 14 | Reviews record | Surveys & Notices > **Record review**, beside CSAT and NPS: left (yes, no, declined), type (Google or video), date, note. Reports how many clients left reviews and the conversion against a target (default 30 percent, a setting). |
| 15 | Feedback theme tags | A theme list (trust, communication, speed, documents, payment, personal touch), editable under Reminder Settings. Used on every CSAT and NPS reason and, optionally, on conversation notes. The Surveys tab and the report count them. |

## Nice-to-have (later)

| # | Request | Where it is |
|---|---|---|
| 16 | First-response timer | Already measured (each ticket has a first-reply due time and is flagged late). The ticket now shows the first reply and whether it was on time. As the request notes, a hand-logged reply may not match the real reply time. |
| 17 | Inspection attendance on lead records | Sales already records site inspections against a lead or client: estate, plot, date, time, physical or virtual, officer, notes and result, and logs each visit on the lead. It records the one person who booked, not a list of everyone who attended. Recording every attendee would be a small extension if Sales wants it. |
| 18 | Birthday reminders | Done. CX is alerted on the day. |
| 19 | Monthly report with trends and download | Reports tab: the month and the three before it (tickets, complaints, WhatsApp tickets, CSAT, NPS, reviews, conversations, wellness visits, naira collected in Tri-Pay), complaints by type and channel, repeat complainants, themes, review conversion. Choose any month; download as CSV. The collections figure comes from confirmed Tri-Pay payments. |
| 20 | Milestone notices by WhatsApp, with opened or replied status | Not built. Milestone notices go by SMS and email. WhatsApp sending and receiving exist in the system but need an approved message template and the WhatsApp provider connected first. |
| 21 | Survey sending | Already there: the CSAT link goes out when a ticket is closed and the NPS link at each milestone. Manual entry (request 6) covers clients who prefer to answer on the ground. |

## Things to know

- The daily rounds (behind on payment, documentation clock, check-ins, birthdays) run every hour on a server that stays up. On the hosted demo, which has no background timer, they run when someone opens Customer Experience.
- Reminder alerts go to the Customer Experience and Head of Customer Experience roles; documentation alerts also go to super admin (a setting).
- Nothing in the existing service desk was removed.
