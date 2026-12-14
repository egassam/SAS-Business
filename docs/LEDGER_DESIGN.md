# Replace QuickBooks, part 1: general ledger design (draft, 2026-12-14)

Written before any code, at the owner's request ("Go with the write up"), so the next session can build part 1
straight away. Plan and owner's answers: `docs/ROADMAP.md`, Next → Replace QuickBooks. **Check each rule against
the code before building**; where the app already decides something (refund splits, gift income dates, cash or
accrual), the ledger must give the same totals as today's reports.

## Goals
- A real double-entry ledger for every business that subscribes (sole owner, single-member LLC, partnership or
  multi-member LLC, S-corp, C-corp). Every entry balances (debits = credits), in cents.
- Everything the app already records posts to it **automatically**; people only type manual journal entries.
- Today's reports (Profit and loss, Month by month, Sales tax, What you owe clients) keep their numbers. Once the
  ledger is proven equal, they read from it.
- Works for both **cash and accrual** (the business's existing setting).
- Owner starts fresh on January 1, 2027; other businesses bring opening balances later (part 6).

## Tables (new migration)
- `ledger_accounts`: id, business_id, code (e.g. "4000"), name, type (`asset`, `liability`, `equity`,
  `income`, `cost_of_goods`, `expense`, `other_income`, `other_expense`), subtype (e.g. `bank`, `credit_card`,
  `clearing`, `receivable`, `payable`, `fixed_asset`, `accumulated_depreciation`, `loan`, `owed_to_clients`,
  `sales_tax`, `tips_owed`, `owner_equity`, `retained_earnings`), tax_line (see below), system_key (for accounts
  the app posts to, e.g. `sales_services`; not removable), hidden, created_at. Unique (business_id, code).
- `journal_entries`: id, business_id, date (text YYYY-MM-DD), basis (`both`, `cash`, `accrual`), source
  (`sale`, `refund`, `invoice`, `invoice_payment`, `expense`, `mileage`, `membership_charge`, `gift`,
  `package`, `deposit`, `fee`, `stripe_payout`, `manual`, `opening`, `year_close`, ...), source_id, memo_enc
  (FieldCrypto: a memo can name a client), created_by, created_at, reversed_by (id), locked.
- `journal_lines`: id, entry_id, account_id, debit_cents, credit_cents (one is 0), owner_id (for equity lines
  of a particular owner), class/location id (later).
- `ledger_settings`: business_id, entity_type, books_start_date, closed_through (date; nothing on or before it
  can change), fiscal_year_start_month (default 1).
- `business_owners` (part 2, listed here so equity lines can point to it): id, business_id, name_enc,
  ownership_bps.

Postings are made **in the same database transaction** as the thing they record (sale, refund, expense...), by
one module (`apps/api/src/ledger.ts`) with one function per source. A change to a source (an expense edited)
**reverses** the old entry and posts a new one; nothing is updated in place. Audit: `ledger.entry_create`,
`ledger.entry_reverse`, `ledger.account_*`, ids and amounts only (amounts are not PHI; no names, no memos).

Cash and accrual: most entries are the same for both (`basis = both`). Where they differ (invoices, bills,
gift income dates), post a pair: one `accrual` entry and one `cash` entry. Reports filter by the business's
basis. This keeps switching bases instant and both sets of books always correct.

## Default chart of accounts
One base list for all, with equity by entity type. Numbers leave room to add accounts. Tax lines say where each
account goes on the return (Schedule C line, 1065 / 1120-S / 1120 line); part 2 builds the tax reports from them.

Assets (1000s)
- 1000 Checking, 1010 Savings, 1050 Cash drawer / petty cash
- 1100 Card payments on the way (Stripe clearing: card sales land here until Stripe pays out)
- 1110 Other payment apps on the way (Venmo, Cash App, Zelle, if not deposited the same day)
- 1200 Money clients owe (invoices; accounts receivable)
- 1300 Products on hand (inventory, only if the business tracks product cost; otherwise products are expensed)
- 1400 Prepaid expenses
- 1500 Equipment, 1510 Furniture, 1520 Computers, 1530 Vehicles, 1590 Accumulated depreciation (contra)

Liabilities (2000s)
- 2000 Bills to pay (accounts payable; part 4)
- 2100 Business credit card (one account per card; part 3)
- 2200 Sales tax to pay
- 2300 Tips owed to staff
- 2400 Packages owed to clients (unused visits paid ahead)
- 2410 Gift certificates owed
- 2420 Account credit and deposits owed to clients
- 2430 Membership dues paid ahead (yearly plans on accrual)
- 2500 Payroll taxes to pay, 2510 Wages to pay (only when payroll is turned on)
- 2700 Loans (one account per loan; part 5)

Equity (3000s), by entity type
- Sole owner / single-member LLC: 3000 Owner's investment, 3100 Owner's draws, 3900 Retained earnings
  (or "Owner's equity" carried forward)
- Partnership / multi-member LLC: per owner, 3000-n Capital: <owner>, 3100-n Draws: <owner>; 3900 Retained
  earnings is closed into the partners' capital accounts by ownership share at year end
- S-corp: 3000 Common stock, 3050 Paid-in capital, 3100 Shareholder distributions, 3900 Retained earnings
  (owners are paid wages through payroll; distributions are separate)
- C-corp: 3000 Common stock, 3050 Paid-in capital, 3200 Dividends paid, 3900 Retained earnings
- 3950 Opening balance equity (only for opening entries; should be zero after setup)

Income (4000s)
- 4000 Service sales, 4100 Product sales, 4200 Memberships, 4210 Membership sign-up fees,
  4300 Classes and drop-ins, 4400 No-show and late-cancel fees, 4500 Credit card surcharges,
  4600 Gift certificates and packages kept (expired or kept on closing), 4700 Software subscriptions
  (software company type), 4900 Discounts (contra income, debit balance) and 4910 Refunds (contra income)

Cost of goods (5000s)
- 5000 Product cost (only with inventory tracking)

Expenses (6000s): map one-to-one from today's 18 expense categories (keep their names, which follow Schedule C),
plus 6900 Card and payment fees (Stripe fees), 6910 Car and truck (mileage), 6920 Depreciation,
6930 Wages, 6940 Payroll taxes, 6950 Interest.

Other (7000s / 8000s): 7000 Interest earned, 8000 Other expenses. Owner's draws are **never** expenses.

## How each thing posts (Dr = debit, Cr = credit)
Amounts in cents; where a payment covers several kinds of line, split exactly as today's refund and report code
does (in proportion; rounding remainder on the largest line).

Point of sale sale (paid now)
- Dr the payment's account per method: cash → 1050, card (Stripe) → 1100, Venmo/Cash App/Zelle → 1110 (or bank
  if the owner says these go straight to the bank), check → 1000 (or an "undeposited" account later), account
  credit → 2420, package visit → 2400, gift certificate → 2410
- Cr 4000 / 4100 / ... for each line before tax, less its share of the order discount (or Dr 4900 for the
  discount, if the owner wants discounts shown; pick one and keep it the same as today's P&L)
- Cr 2200 for sales tax; Cr 2300 for tips; Cr 4500 for a card surcharge
- A visit paid by package or gift certificate: income on the visit day (that's when 2400/2410 is debited),
  matching today's rule.

Refund: the reverse, split in proportion across income, tax, tip and prepaid (as today); Dr 4910 Refunds (or
reduce the income account; choose one to match today's P&L), Cr the account the money goes back to.

Package or gift certificate sold: Dr payment account, Cr 2400 or 2410 (not income). Used: Dr 2400/2410, Cr
income. Expired or kept on closing: Dr 2400/2410, Cr 4600, on the date today's `giftIncome` uses (state law).

Account credit and booking deposits: paid in: Dr 1100, Cr 2420. Used at checkout: Dr 2420 (it is a payment
method). Kept deposit on a late cancel or no-show: Dr 2420, Cr 4400. Refunded: Dr 2420, Cr 1100.

Invoices
- Accrual: sent → Dr 1200, Cr income (+ 2200 tax). Payment → Dr payment account, Cr 1200.
- Cash: nothing when sent; each payment → Dr payment account, Cr income and tax in proportion to the amount paid.
- QuickBooks carried-over balances (imported): opening entry Dr 1200, Cr 3950 (they were income last year).

Memberships: each dues charge → Dr payment account, Cr 4200 (+ tax); sign-up fee → 4210. Yearly plans on accrual:
Cr 2430 when paid, then Dr 2430 / Cr 4200 one twelfth a month (as the software books do today). Failed charges post
nothing. Class drop-ins: Cr 4300. Class late-cancel fees: 4400.

No-show and late-cancel fees: when paid, Dr payment account, Cr 4400 (accrual: when charged, Dr 1200).

Expenses: Dr the expense account for its category, Cr the "paid with" account (cash 1050, card 2100, bank 1000,
owner's own money → 3000 Owner's investment / partner capital). Repeating expenses post on each date.
Receipt photos stay attached to the expense, not the entry.

Mileage: Dr 6910 Car and truck at the year's IRS rate, Cr 3000 Owner's investment (the owner paid with their own
car) unless the business owns the vehicle (then actual costs are expenses and mileage is a record only; setting).

Stripe: card sales sit in 1100 until a payout. Payout → Dr 1000 Checking, Dr 6900 fees, Cr 1100. Needs the payout
list from the business's Stripe account (already connected for most businesses); until reconciliation (part 3)
exists, post fees when known and leave 1100 to be cleared on reconciliation.

Payroll (only when turned on): gross wages Dr 6930, employer taxes Dr 6940, Cr 2510 net pay and Cr 2500
withheld and employer taxes; paid → Dr 2510/2500, Cr 1000.

Software subscriptions (software company type): as `software-books.ts` does now, moved onto 4700 / 2430 / 6900.

Manual journal entries: any balanced lines; memo encrypted; not allowed on or before `closed_through`; can be
reversed. Common templates in the UI: owner put money in, owner took money out, move money between accounts,
pay a credit card, loan payment (part 5 automates these).

## Year end and locking
- "Close the books through <date>": sets `closed_through`; nothing dated on or before it can be added, changed or
  reversed (a sale refunded later posts on the refund's date, as now). Reopening is owner only, audited.
- Year close: income and expense accounts are rolled into 3900 Retained earnings (reports compute this; no
  physical entry needed except for partnerships, where 3900 is split into each partner's capital by share, and
  draws are closed into capital).

## Reports in part 1
- Trial balance (any date; debits and credits must be equal; download CSV).
- General ledger (an account's entries for a period, with running balance; download CSV).
- Journal (all entries; manual ones marked).
- Chart of accounts screen: add, rename, hide (not delete once used), set tax line; system accounts locked.
- A **check** that runs in tests and nightly: for each business, ledger income, tax, tips and owed-to-clients
  totals equal today's report numbers for the same period and basis. Differences are a bug, not a warning.

## Existing data
- Businesses with history: a one-time **backfill** posts entries for everything already recorded, from the
  books start date (default: the first sale or expense). Runs as a job, idempotent (unique (source, source_id,
  basis)), then the check above must pass before the ledger is shown.
- The owner's own business starts January 1, 2027 with zero balances except what they type in as opening balances
  (bank balance, card balances, equipment, loans) on a simple Opening balances screen (posts `opening` entries
  against 3950, then they move 3950 into owner's equity).

## Permissions
- See the ledger and reports: `finance:read` (owner, admin, manager, bookkeeper; the Accountant role in part 7).
- Manual entries, chart of accounts, opening balances: `finance:write` (owner, bookkeeper).
- Closing and reopening periods, entity type: owner only.

## HIPAA
- The ledger holds amounts, dates, account names and ids. Client names never go into account names or memos
  automatically; memos typed by people are encrypted. Reports show "Sale #123", not client names, except where
  today's reports already show clients to roles allowed to see them.

## Tests to write
- Core: every posting function balances; cash and accrual pairs; proportional splits with rounding; year close
  for each entity type.
- API: each source posts, edits reverse and repost, closed periods refuse, backfill is idempotent, the
  ledger-equals-reports check across a month of fake activity (sales with discount, tax, tip, refund, package,
  gift, deposit kept, invoice part paid, membership yearly, expense on card, mileage), audit without PHI.
- Browser (phone and desktop, axe light and dark, 320px, 200% text): chart of accounts, a manual entry,
  trial balance, general ledger, opening balances.

## Owner's answers (2026-12-14)
1. Discounts and refunds: **their own lines** in Profit and loss (owner: "yes"). Post discounts to 4900 and refunds
   to 4910; income accounts show sales before discounts. Today's P&L totals (net income) must still match.
2. Venmo, Cash App and Zelle: **straight into the bank** (owner: "yes"). Post them to 1000 Checking, not 1110;
   drop 1110 from the default chart.
3. Product cost (inventory): **later** (owner: "later"). Products stay expensed when bought; 1300 and 5000 are
   not in the default chart for now.
4. Account numbers or names: **both** (owner: "both"). Every account has a number and a name; screens and reports
   show "4000 Service sales".
