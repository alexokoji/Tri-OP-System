# Accounting: the specification against what is built

Source: "TriOp Accounting Module: Build specification for the developer" (Anthony Chidozie, Accountant, 21 November 2026).
Status key: **Built** (works as the spec describes), **Partly** (exists, needs changes), **Not built**.

## What exists today

A double-entry ledger (append-only journals in kobo, reversals, open and closed months), a chart of 13 accounts, manual journals with approval, requisitions with approval limits, vendors, bills, bill payments and payables aging, client payments and instalments from Tri-Pay, invoices, bank accounts with statement import, matching and reconciliation, fixed assets with depreciation and disposal, a payroll journal, VAT and WHT schedules with remittances, a month-end checklist with reopen requests, a cash flow statement, trial balance, profit and loss and balance sheet.

## Section by section

| Spec | Topic | Status | What is needed |
|---|---|---|---|
| 2 | Page layout: five cards, year picker, Download All, Reports tab, Expenses / Receivables / Assets / Inventory / Liabilities / Equity tabs | Partly | **Step 1 done:** five clickable cards, year picker, Reports tab, Equity tab, wrong-side warning. Still to come: Download All and the Expenses / Receivables / Inventory / Liabilities tabs. |
| 3, 4 | One posting service, balance check, open period, no deletes, control accounts, status flow, approvals, attachments with labels, audit log, numbering (JV-, REQ-, EXP-, BILL-, PV-, INV-, RCT-, FA-), estate and department tags on every line, money in kobo | Partly | Posting service, balance check, open-period check, reversals, audit and kobo exist. Missing: estate and department tags on journal lines, control-account protection from manual journals, labelled attachments on every document, the spec's numbering prefixes, "creator cannot approve" on every document type. |
| 6 | Chart of accounts: sub-types, parent accounts, control flag, current or non-current, bank details, the 50-account starter list, account detail page with running ledger | **Built (step 1)** | Starter chart of 52 accounts, today's accounts renumbered with history kept, sub-type, parent, control flag, bank group, description, code-range checks, account ledger with running balance. (Original gap: Today's chart is 13 accounts on a different numbering (for example 2100 is Accounts payable today and VAT payable in the spec). starter chart, account fields, renumbering, account ledger page.) |
| 7 | Journals: approval, reversing journals, recurring journals, copy, totals bar | Partly | Approval and reverse exist. Reversing-next-month and recurring journals are not built. |
| 8 | Expenses: requisitions with advances and retirement, expense claims, petty cash, receipt inbox, missing-receipts report | **Built (step 2)** | Requisition types (advance, supplier, purchase) with estate; advance paid to 1110 and retired to estate development with cash returned; no new advance while an old one is open past the allowed days; claims (line manager, then accountant; 2050 reimbursements payable; VAT split; receipt above the limit); petty cash boxes, vouchers, cash count and approved top-ups; receipt inbox; labelled proof (files can be added, never removed); missing receipts by staff and month. Tested against the spec's own figures. |
| 9 | Payables: supplier record with second-person approval of bank detail changes, duplicate invoice block, pay-run with bank upload file, payment voucher PDF, WHT at payment | Partly | Supplier approval, bank-detail change approval, duplicate invoice block (same supplier and invoice number, rejected bills excluded) and WHT at payment exist. Still to do (step 4): bulk bank upload file and payment voucher PDF. |
| 10 | Receivables: contracts and instalment schedule, receipts with official receipt PDF, deposits held as a liability until allocation, cost of plot and commission posted at allocation, statements of account, refunds | **Mostly built (step 3)** | The company chooses when a sale becomes income (contract, allocation or full payment; today's behaviour, at the contract, stays the default). Before that, client money is held in 2030 Customer Deposits; on allocation the deposits become sales, the rest a receivable, the plot cost and the realtor commission are posted, and Tri-Pay's approved commission is not expensed twice. Receipts name the bank and reference, get an RCT number, and are approved by a second officer. Statement of account and receivables aging (total agrees with 1100). A revoked sale that was never recognised refunds from 2030. Still to do: receipt and statement PDF with email to the client (step 6), plot cost entry (step 5), refund with charges per contract. |
| 11 | Banks: five accounts in Operations and Development groups, record payment and receipt with required proof, transfers, development-only rule, statement upload and reconciliation | **Mostly built (step 4)** | Bank tab opens on balances by group (ledger, statement, unmatched lines, last reconciled). Record payment (bank always chosen, method, lines with estate, WHT, bank charge to 6800, VAT split), record receipt (cash and cheque need the teller), transfers between our own banks, all approved before they post and refused without the required proof (labels: invoice, receipt, POS slip, transfer confirmation, teller). Development banks are for development only (blocked, or sent to the Managing Director by setting). Missing proof report by bank, staff and month. Still to do: one-click reconcile screen layout of 11.7, cash book and bank reconciliation PDFs (step 6). |
| 12 | Fixed assets: register, monthly depreciation (starts the month after purchase), disposal gain or loss | **Built** | Register, depreciation preview then post, disposal. Asset numbers now start FA-. New (step 5): an Assets at a glance card groups every asset account as the balance sheet does, and the groups add up to total assets. |
| 13 | Inventory: plots held for sale, estate development in progress, allocate cost to plots | **Built (step 5)** | Plots page with cost, price and client per plot and totals per estate; estate development page showing 1210 by estate; Allocate cost to plots (equally or by size, 1210 to 1200); a plot sold before its cost was known is costed when the cost is spread; control check that the plot register agrees with account 1200. |
| 14 | Liabilities page and loans with a repayment schedule split into principal and interest | **Built (step 5)** | Liabilities page (current and non-current, where each comes from, agrees with the balance sheet); loans with a schedule that splits each payment into interest and principal and posts each repayment. |
| 15 | Equity page, opening balances screen (balancing to 3900), year-end close into retained earnings | **Built** | Equity page, opening balances, and Close year: one journal dated the last day of the year moves the profit into 3020; the year's income statement leaves it out; next year starts at zero. |
| 16 | Payroll journal with PAYE, employee and employer pension and net pay posted to payable accounts | **Built (step 5)** | Posts gross and employer pension as expense, with net pay (2060), PAYE (2120) and pension (2130) owed; then Mark salaries as paid clears 2060 against the bank. Tested on the specification's November example. |
| 17 | Tax codes table (rates are settings), VAT, WHT, filing locks | Partly | **Step 5:** tax codes table (name, rate, account, start and end date); the current VAT and WHT rates come from it. Still to do: standard, exempt and zero-rated codes on invoice and bill lines, and locking filed periods. |
| 18 | Period close checklist of 11 items with control checks | **Built (step 6)** | The checklist now includes the missing-proof report being empty, advances retired, plot sales costed, the four control checks (1100, 2010, 1200, fixed assets) and the management pack signed off, alongside the existing checks. |
| 19, 20 | Reports: trial balance, income statement, balance sheet, cash flow, changes in equity, general ledger, statement of account, aging, bank reconciliation, fixed asset register, plots valuation, expense report, VAT and WHT, cash and bank balances, cash book; compare columns; drill-down; PDF and Excel | **Built (step 6)** | All of them, each as a document with the same frame, on screen, as PDF and as Excel (real numbers, frozen header, totals as formulas, Triconna_[Report]_[date] file names). The cash flow and changes in equity are tested against the specification's own figures. |
| 21 | Download All: the management pack as PDF, Excel or ZIP, with accuracy checks | **Built (step 6)** | Panel with period (month, quarter, year to date, custom), comparison, estate, what to include, comments, format. Cover, contents with page numbers, key figures, the statements and schedules, bank reconciliations, sign-off page. Accuracy checks run first; a failed check is reported and the pack is still produced. Each pack is saved with a version number. Not yet: a copy in the Documents library, background build with a notification. |
| 22 | Database tables | Partly | About half exist. New: suppliers/receipts details, petty cash, claims, advances, loans, tax codes, report exports, labelled attachments. |
| 23 | Tests, including the sample figures in section 20 (trial balance 295,700,000 both sides, profit 23,100,000, assets 193,900,000, cash 18,400,000) | **Built** | The trial balance, income statement, balance sheet, cash flow and changes in equity all reproduce the specification's figures. |

## Follow-ups after step 6 (all built)

- **Tax codes on lines.** Each bill line and invoice line can carry its own VAT code (rate taken at the document date); lines without one follow the document's VAT setting.
- **Filed tax periods are locked.** Once a month's VAT or WHT is recorded as remitted, a bill or invoice dated in that month is refused (409). The tax office receipt can be attached to the remittance.
- **Refund with charges.** A revocation request can carry the contract's cancellation charges; the client is refunded paid less charges (or an amount you enter) from the bank you choose, the charges are booked as income, and the plot's cost returns to inventory.
- **Loans.** The balance sheet splits the loan into instalments due within 12 months (current) and the rest (non-current).
- **Download All runs in the background.** The request returns at once; the pack is built on the server, a copy is saved in the Documents library, and the person is notified (and the screen opens the result) when it is ready or if it fails.
- **Official receipt and statement PDFs** can be downloaded and emailed to the client from Receivables (a client without an email address is refused with a clear message).
- **One-screen bank reconciliation (spec 11.7).** Statement lines on the left, TriOp entries on the right, live figures on top; Match, Create entry, Transfer between own banks (posts a journal and matches, no income or expense) and Skip; Finish signs off and is enabled only when every line is dealt with and the difference is zero.

Still open: loan repayment has no approval step.

## The QuickBooks-style flow (built at the accountant's request; statement upload, no live bank feed)

- **Bank rules.** Words in a statement line (contains, starts with, is exactly), money in or out, an optional bank and amount range, then an income or expense account, or a transfer to another bank. A rule only suggests (the line shows "Apply rule"), or posts by itself when marked automatic. Rules run after every statement import and on demand.
- **Pay several bills at once.** Choose approved bills, a bank and a date: the run schedules each bill's balance, gives a CSV for the bank (beneficiary, bank, account, amount, narration), and one "Mark paid" posts every payment. A run can be cancelled before it is paid. Suppliers without approved bank details are refused.
- **Recurring journals and bills.** Weekly, monthly, quarterly or yearly. Each due date makes an ordinary manual journal or vendor bill that goes through the usual approval; nothing posts by itself. A daily job creates what is due, and "Make one now" and "Create due now" are on the Journals tab.
- **Undo a reconciliation sign-off.** The latest sign-off of a bank account can be undone with a reason and an executive's approval. It stays in the history, marked undone, and the earlier sign-off becomes the last one.
- **Posted after close.** The report "Edited after close" (Reports, Ledgers) lists entries dated in a month that were posted after the month had been closed, who posted them, and the reason the month was reopened.

## Corrections after the accountant's review

- **Requisitions** can be edited by the person who raised them until they are approved. Saving restarts the approval on the new amount.
- **Budgets**: every budget that is set or changed goes to the accountant (finance officer) for approval, and a pending or returned change can be edited.
- **Sales contracts** are gone from Accounting. A client's **statement of account** is now on the client profile in Customer Experience (view, PDF, email).
- **Chart of Accounts** is the only place the five summary cards show.
- **Expenses** fill themselves in: an "All expenses" list is read straight from the ledger with where each one came from. The receipt inbox is removed.
- **Missing receipts**: each item opens, and a receipt can be uploaded for it later; it then leaves the list.
- **Reports** use the layout in section 19 (list on the left, period and filters on the right) with the missing reports added: instalments due, supplier statement, depreciation schedule, requisitions and advances.
- **Manual journals (7.2)**: reference, type (normal, recurring, reversing), per-line estate, department and note, save as draft, edit and submit later, copy, submit disabled until debits equal credits. Reversing journals post their opposite on the first day of the next month; recurring ones create a monthly template. Control accounts need an administrator with the reopen right.
- **Numbering** follows the specification: calendar-year numbers such as JV-2026-00001, BILL-2026-0001 and REQ-2026-0001.

## Detail pass against the specification (built)

A line-by-line read of the specification against the screens, with these gaps closed:

- **Tab order** follows the spec: Chart of Accounts, Journals, Expenses, Receivables, Payables, Bank, Assets, Inventory, Liabilities, Equity, Payroll, Tax, Period Close, Reports.
- **Negative money** shows in brackets everywhere, for example (₦1,250,000).
- **Account form** has parent account, default tax, description and active/inactive. An inactive account cannot be chosen for new entries. The account ledger drawer has Edit, Deactivate, PDF and Excel.
- **Reversals** keep the original number with `-R` (JV-2027-00012 reverses as JV-2027-00012-R).
- **Attachments with a label** on journals, bills, invoices, receipts and fixed assets (as well as expenses). They can be added and viewed but never removed.
- **Journal form** shows running debit, credit and difference totals, takes attachments before it is submitted, and the list filters by date range and who created the journal.
- **Payment vouchers.** Every supplier payment gets a PV number and a printable voucher PDF (payee, items, amount, bank, who prepared and who approved). Bank payments have one too.
- **PAYE and pension schedule** report (Reports, Tax): what is due for a month, taken from the payroll journal, with due dates.
- **Income tax estimate** on the Tax tab: profit before tax for the financial year times the company rate (from a tax code on 2140 or typed in), less what is already provided; one click posts the provision (Dr 8200, Dr 2140) through approval, and a second provision for the same figures is refused.
- **Loan repayments need a second person.** Asking for an instalment no longer posts anything; it goes through approval (one approver up to ₦1,000,000, accountant then Managing Director above). The journal posts when approved; the schedule shows Waiting for approval, Rejected or Returned.

Not done, on purpose or for lack of data: a net-salary bank upload file (the system holds only company payroll totals, not each employee's net pay); opening balances per client and per supplier (they come in as opening journals).

## Accountant feedback, round two (built)

- **Cards** are figures, not links. The Chart of Accounts cards follow the Type filter: nothing selected shows all five; Operations, Development or Savings shows Cash at bank; Income shows Income this year; Expense shows Expenses this year; Liability, Equity and Asset show their own total. Cards that repeated those figures elsewhere are gone (Equity tab now shows Share capital, Retained earnings and Opening balance equity; Bank shows only the reconciliation cards).
- **Add account**: no code (the system gives the next free number for the kind) and no system sub-type list. The type is Operations, Development, Savings, Investment, Income or Expense; Operations, Development and Savings are the bank accounts (the old Bank group field is gone). A sub-type is a name picked from the ones already added, or typed on the form with Add a new sub-type. Two accounts cannot share a name.
- **Journals**: Debit and Credit columns in the list, and the printed Journal Listing shows each journal's debit and credit total above its lines. The Awaiting approval, Rejected and Reversed cards are removed.
- **Expenses cards** on every Expenses screen: Expenses this period (this month), Approved, Rejected.
- **Requisitions**: What is it for is now the expense (an expense account's name) chosen from a list, with Add a new category on the form; optional detail after it. After approval the accountant can Put in progress (and back to Approved), Mark as disbursed, or Reject with a reason (a rejected requisition tells the staff member why). Once disbursed, Add proof of payment; the staff member and the accountant can both open it.
- **Claims**: each line has a description (what the expense or purchase was), a category with a box to type a new one, and either an estate or a department (not both). A receipt is needed for every line, whatever the amount, and the same for petty cash vouchers and advance retirement. After approval the accountant can Put in progress, Mark as disbursed or Reject with a reason (rejecting takes back the entry posted at approval); proof of payment is added after disbursement. Claim approvals refresh their list when the drawer opens.

- **Receivables page** now has the sub-pages of specification 10: Clients (what each client bought, paid, holds as deposit and owes, with the client's profile one click away), Invoices (the one-off charge invoices from Finance), Receipts, Refunds (revocations with the refund and the charges kept, read-only; they are asked for on the sale) and Aging. Sales contracts (with the instalment schedule: due date, description, due, paid and status Upcoming, Due, Part-paid, Paid or Overdue) and the Statement of account (view, PDF, email) were put back on request; a client's statement is also on their profile in Customer Experience.

Not changed: Liability and Equity accounts can no longer be added from the form (they are not in the type list you gave), but the ones already in the chart stay and can be edited.

## Alignment pass against the PDF, wording and layout (built)

- **Payables** has the PDF's four sub-pages: Suppliers, Bills, Payments, Aging. "Vendor" is now "Supplier" everywhere in Accounting. Client invoices no longer sit on this page (they are under Receivables, Invoices).
- **Assets** has two sub-pages: Assets (the overview of every asset group) and Fixed Assets (the register, Run depreciation with month, preview and post, Dispose).
- **Bank** opens on the balances table of 11.2 with the As-at date and the buttons Record payment, Record receipt, Transfer and Upload statement. Clicking a bank opens that bank's own page: balance, money in and out this month, its ledger lines, its statement lines, and Reconcile, Upload statement and Cash book. The reconcile screen buttons read Match, Create, Transfer, Skip, Finish. The payment form has a Department on each line.
- **Receivables** sub-pages are exactly Clients, Sales contracts, Invoices, Receipts, Aging. Statement of Account opens from a client or a contract, and is also in Reports under Clients. Refund or cancellation is on the contract.
- **Journals**: the list reads Number, Date, Description, Debit, Credit, Created by, Status, and filters by status, dates and created by. The form follows 7.2: Date, Description, Reference, lines (Account, Line description, Debit, Credit, Estate, Department), totals bar, Type, Attachments.
- **Payroll Journal** list shows staff, gross, PAYE, employee pension, employer pension, other deductions and net pay.
- **Requisition form** follows 8.1: purpose, type, estate or project, then the items (description, quantity, unit cost, amount, expense account) with the total, and an optional quotation. Each item is charged to its own expense account when the requisition is disbursed.
- **Requisition approval bands** follow 8.1: up to ₦200,000 the Head of Department then the Accountant; up to ₦1,000,000 the Head of Operations as well; above that the Managing Director instead. A company that still had the old built-in bands is moved to these; one that set its own keeps them. They stay editable in Admin, Approval rules.
- **Net-salary bank file** (16): on a posted payroll journal, Download bank file gives a CSV of each person's name, bank, account number and net pay, from the payroll HR approved for the month. Tri-OP does not work out each person's tax, so the journal's deductions are shared out in proportion to pay and the amounts add up exactly to the journal's net pay. Anyone without bank details stops the file and is named. Check against the provider's payslips before it goes to the bank.
- **Page header** no longer says "double-entry ledger". The Equity page is the table of 15.1 without extra cards.

## Where the accountant's corrections differ from the PDF (decided)

The owner's instruction: follow the PDF, but do not change anything already built from the accountant's own later corrections. So these seven stay as the accountant corrected them, and everything else follows the PDF:

1. Add account form: no code box, no sub-type list, types Operations / Development / Savings / Investment / Income / Expense (PDF 6.2 shows a code and a sub-type list).
2. Summary cards are figures, not links, and follow the Type filter (PDF 2.2 says each card opens a page).
3. Receipt inbox removed; a receipt is needed on every line whatever the amount (PDF 8.2 and 8.4 use a receipt inbox and a ₦5,000 limit).
4. Expenses sub-pages: the list reads from the ledger (PDF 8 lists four sub-pages including Receipt inbox).
5. Claims: no approve / In progress / Disbursed buttons on the claim itself; the accountant puts them in progress and disburses after approval (PDF 8.2 shows one payment batch).
6. Requisition "What is it for" is an expense category chosen from a list (PDF 8.1 has a free-text purpose).
7. Journal list has Debit and Credit columns and no Awaiting / Rejected / Reversed cards (PDF 7.1 shows one Amount column).

## Proposed order (follows the spec's build order)

1. **Foundation.** The starter chart (renumbering today's accounts, history kept), account fields, estate and department tags, opening balances, equity page, the five cards with a year picker, account ledger page with running balance, red wrong-side warning. Trial balance, income statement and balance sheet in the spec's format with compare columns, tested against the spec's sample figures.
2. **Expenses and payables.** Advances and retirement, claims, petty cash, receipt inbox with labelled proof, the duplicate-bill block.
3. **Receivables.** Deposits held until allocation, cost of plot and commission entries, receipts, statements of account, aging.
4. **Bank.** Groups, record payment and receipt with required proof, transfers, development-only rule, missing proof report, balances view.
5. **Assets, inventory, liabilities and loans, payroll and tax alignment.**
6. **Reports and Download All.** Remaining reports, PDF and Excel in the spec's frame, the management pack, the period close checklist.

## One decision before step 1

The spec's chart uses different codes from today's. Renumbering keeps every account's history (only the code and name change) but touches the posting rules, the seed data and many tests. The spec says to do it (it also tells us to rename today's "1010 Bank – Collections" to a real bank). Mapping proposed:

| Today | Becomes |
|---|---|
| 1010 Bank – Collections | 1010 Moniepoint – Operations |
| 1020 Cash on hand | 1050 Petty Cash – Head Office |
| 1100 Client receivables | 1100 Trade Receivables – Clients |
| 2100 Accounts payable | 2010 Trade Payables – Suppliers |
| 2200 Commissions payable | 2040 Realtor Commission Payable |
| 2300 VAT / WHT payable | 2100 VAT Payable (WHT 2110 added) |
| 3000 Owner's equity | 3010 Share Capital |
| 4000 Property sales income | 4010 Sales – Plots & Land |
| 4100 Other income | 4030 Documentation & Survey Fees |
| 5100 Realtor commission expense | 6030 Realtor Commissions |
| 5200 General & administrative | 6200 Rent, Utilities & Office |
| 5300 Marketing expenses | 6100 Marketing & Events |
| 5400 Salaries & wages | 6010 Salaries & Staff Costs |
