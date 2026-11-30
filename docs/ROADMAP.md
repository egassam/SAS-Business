# Roadmap

## Decisions (owner)
- 2026-11-29: Hosting will be **AWS** (BAA accepted in AWS Artifact). No AWS resources yet; nothing on AWS without the owner's approval.
- 2026-11-29: First module: **Scheduling**.
- 2026-11-29: SAS Business logo stays in the app ("Powered by SAS Business"); each business customizes its own logo, name and color.
- 2026-11-29: Medical businesses need **insurance billing with codes** and **SOAP notes**.
- 2026-11-29: SAS Business is a **monthly subscription priced by number of users and locations**. Prices: placeholders until the owner sets them.
- 2026-11-29: The owner will test in their **massage therapy practice**, run **on the owner's own computer** (docs/LOCAL_INSTALL.md) before moving to AWS. Real client data never goes into development sessions; development uses fake data only. Whether HIPAA applies to the practice during testing is the owner's determination.
- 2026-11-29: Insurance: start with printable CMS-1500 claims (works for health, auto/PI and workers' comp), then electronic claims through a clearinghouse with a BAA.
- 2026-11-29: The owner's test computer is **Windows**.
- 2026-11-29: Repeating appointments must keep scheduling forever (no silent end), so future double-booking is impossible.
- Earlier request (not yet confirmed again): import the practice's Google Calendar and QuickBooks clients. Plan: file imports (.ics, CSV/Excel) first, run on the owner's computer.

## Done
### Phase 0: Foundation (branch `foundation`)
- Monorepo: `packages/core`, `apps/api`, `apps/web`.
- Accounts, sessions (15 min idle), lockout, TOTP two-step sign-in (required for health care).
- Businesses from templates, memberships and roles, module on/off.
- Encryption of identifying fields, append-only hash-chained audit log, Activity screen.
- AI coach: built-in guidance now, Bedrock adapter ready; redaction, daily limit, audited.
- Setup wizard, dashboard, modules, account screens; phone tab bar, desktop side bar.

### Branding
- SAS Business mark (sign-in, app icon, "Powered by SAS Business").
- Per business: logo upload (PNG/JPG/WebP, verified by file signature), display name, brand color.
- Brand colors adjusted automatically for WCAG AA contrast on every surface, light and dark.

### Local install
- One Docker image (API serves the web app), Postgres with a persistent volume.
- Double-click start files for Mac and Windows; `scripts/local.sh` / `local.ps1`: start, phone, stop, backup, restore, update.
- Keys generated on first run into `.env` (owner must back it up).

### Scheduling (first part)
- **Repeating appointments never run out (owner requirement, 2026-11-29):** a series is stored as a rule and expanded for any dates; it only ends when a person stops it, or sets an end when booking.
- Double-booking checks cover all future dates (`findConflicts` in `packages/core/src/recurrence.ts`: one lcm period of the 400-year calendar cycle proves two never-ending series can never collide), for the staff member and the client; simultaneous bookings are serialized with per-calendar locks.
- Massage therapy business type with 30/60/90-minute services; encrypted clients; services; day/week agenda; new appointment with repeat options (weekly every 1-8 weeks on chosen days, monthly by date or weekday, daily; ends never/date/count) and a plain-language summary; cancel one visit, move one visit, stop repeating, make a one-time appointment repeat forever.
- Navigation: Home, Schedule, Clients, More.

### Scheduling (second part) and imports
- Change a repeating series from a date forward (time, length, how often, day, staff, service); earlier visits unchanged; all future dates re-checked.
- Working hours (optional, split shifts) with "book anyway"; time off blocks one-time bookings and lists affected repeating visits.
- Import: QuickBooks customer lists (CSV or .xlsx, header row found below report titles, columns detected and adjustable, duplicates skipped) and Google Calendar exports (.zip or .ics, time zones converted, repeating rules mapped: no end = forever, end dates, counts, skipped and moved visits; unsupported rules explained). Files are read in the browser; appointments are booked in one request with full double-booking checks.

## Next
1. **Scheduling, continued**: staff invitations, rooms; online booking: clients cancel/reschedule by link, group the time list (morning/afternoon), deposits; text-message reminders.
2. **Intake forms** (health history, consent) to go with SOAP notes; note templates for other specialties.
3. **Insurance billing**: payers, client insurance policies, ICD-10 diagnoses, procedure codes entered by the practice (CPT is AMA-licensed: the full code set needs a license before it can be built in), units and modifiers, CMS-1500 printable claims, claim status, payments; then electronic 837P claims and ERA through a clearinghouse with a BAA.
4. **Subscriptions**: plans by users and locations (Stripe Billing), trial, price preview before adding a user/location, invoices; locations model.
5. Customer Retention, Accounting, Marketing & Ads. POS next steps: card processing (Square or Stripe, card data never on our servers), gift cards, packages/memberships, emailed receipts.
6. AWS production setup (owner approval) and the HIPAA go-live checklist.

## Session log
- 2026-11-29: Foundation built and tested; pushed to `foundation`. Tests: core 8, API 25, browser 8.
- 2026-11-29: Branding and local install. Tests: core 22, API 30, browser 8 (dev servers, repeated 3x) and 8 against the Docker install; backup, restore and restart tested in Docker here. Windows scripts written but not run (no Windows machine in this session).
- 2026-11-29: Recurrence engine and Scheduling. Tests: core 46 (including brute-force comparisons over 3,200+ years), API 47, browser 10 (phone + desktop, axe WCAG 2.2 AA, repeated 3x). Upgrade from the earlier install applied 003_scheduling to a copy of installed data with accounts kept. Rebuilding the Docker image here was blocked by Docker Hub rate limits (429), so the scheduling screens were not re-run inside Docker. Windows scripts still not run on Windows (PowerShell download not permitted in this session).
- 2026-11-29: Series changes from a date, working hours and time off, QuickBooks and Google Calendar imports. Tests: core 68, API 64, browser 14 (x3, Chicago time zone). Found and fixed: the general request limit would have blocked large imports (imports now use one request); an empty client list flicker on the booking form.
- 2026-11-29: Owner installed the local version on a Windows 11 Home laptop (device encryption on, Docker Desktop): the Windows start file built and started it and the browser opened at localhost:8080. First real Windows run; no fixes needed.
- 2026-11-29: Owner hit Windows' script policy ("not digitally signed") running `.\scripts\local.ps1 phone` by hand. Added `scripts\local.cmd` (runs it with a one-time bypass) and double-click files for phone mode and backups; docs updated.
- 2026-11-29: Phone mode confirmed working on the owner's phone over home Wi-Fi (laptop as host). Earlier attempts failed only on Windows' script policy and a mistyped command; no firewall rule was needed (Docker Desktop already allows it).
- 2026-11-29: Owner's QuickBooks export did not show in the import file picker (QuickBooks saves .xls). Picker now shows .xls; files are recognized by content: .xlsx (even named .xls), HTML-table and Excel 2003 XML "xls" are read directly; genuine binary .xls shows how to save as CSV. Not yet confirmed with the owner's real file.
- 2026-11-29: Genuine old Excel (.xls, BIFF8) customer lists are read directly in the browser (own reader: compound file incl. mini stream, shared strings across CONTINUE records, labels, numbers, RK/MULRK, formula results); tested with real xlwt-made files, a hand-built mini-stream file checked by olefile, and a damaged file. One-step updates: Update (Windows).bat / `local.sh update` back up, download the newest version from GitHub, keep .env and backups, rebuild, and keep phone mode (saved as SAS_BIND in .env). Download-and-merge tested here; the PowerShell version not run (no Windows here).
- 2026-11-30: Owner asked to stop requiring two-step sign-in for now (local testing). Added a per-business "Require two-step sign-in" setting (owner only, default on) and "Turn off two-step sign-in" for your own account (password required; owner's one step also stops the business requirement, only after the password checks out). Both audited. Recommend turning it back on before going online. Owner also asked to keep the local install for now rather than move to hosting (2026-11-30); hosted version with "Connect Google Calendar/QuickBooks" stays the plan for customers.
- 2026-11-30: Update (Windows).bat confirmed working on the owner's laptop (first real Windows run): backed up, downloaded, rebuilt, kept data and key. Owner then turned off two-step sign-in from Account and security.
- 2026-11-30: Point of Sale. Owner accepts cash, check, Venmo and Cash App today and wants every method later. Built: checkout from a visit (service price filled in) or a new sale; products/add-ons; line and whole-sale discounts; tip shortcuts; sales tax on taxable items only; split payments; cash change; check numbers; Venmo/Cash App scan-to-pay QR codes with the amount and no note; "Card (other device)" until card processing; numbered printable receipts; refunds (sales never edited or deleted); Sales screen with end-of-day totals by method; Payments and products settings; service prices. Found and fixed: duplicate field labels in split payments; a settings form that could lose typing if it loaded late. Tests: core 87, API 76, browser 18 (x2).
- 2026-11-30: Owner asked for SOAP notes, online booking and email reminders. SOAP notes built: per-visit (or standalone) notes, encrypted; Subjective/Objective/Assessment/Plan; body diagram (accessible checkboxes with a drawing that highlights areas, tappable); pressure; techniques; pain before/after; save draft; sign and lock (database trigger refuses any change or delete of signed notes and addenda); dated addenda; client page with note history; schedule shows note status; new permission notes:write (owner, admin, manager, staff; not bookkeeper). Tests: core 92, API 83, browser 22 (x2). Email reminders and online booking next; online booking only reachable on the owner's Wi-Fi until hosted.
- 2026-11-30: Email reminders: the business's own mailbox (presets and steps for Gmail, Yahoo, iCloud, Outlook, other), password encrypted and never returned, test email, reminders N hours before (2 to 72) for every visit including never-ending series, each visit reminded once (claimed in email_log first), up to 3 tries on failure, per-client opt-out, recent emails list, wording without services or health details. Background sender in the app process (every 5 minutes). Tests: API 89 (real SMTP to a local test server), browser 24 (x2) including a reminder sent by the background sender. Waiting for the owner to say which email they use.
- 2026-11-30: Online booking: public page per business (/book/<name>, no sign-in, business branding), bookable services, open times from working hours minus every visit (incl. never-ending series) plus a buffer, time off, minimum notice and days ahead; client matched by email/phone or added; booked with the normal double-booking and hours checks (refused if just taken); confirmation email; spam guard and rate limits; owner settings with link and QR code. Reachable only on the owner's Wi-Fi until hosted. Tests: core 98, API 96, browser 26 (x2).
- 2026-11-30: Packages (owner sells 5, 10 and 20 packs). Package types (sessions, price, services they cover); sold at checkout to a client (never taxed; no whole-sale discount so value is exact); the payment is money in but recorded as a prepaid balance owed (liability), not earned revenue; "Use 1 session" at checkout pays the covered service at the per-session value (price / sessions, last session takes the leftover cents) and moves that value to earned revenue; refunding a package-paid visit returns the session; refunding unused sessions closes the package (any amount kept is earned); packages bought before SAS Business entered on the client page; Sales shows packages sold, sessions used and the prepaid balance owed; Packages report lists every open package. Also fixed: receipt payments now keep the order they were taken. Tests: core 101, API 104 (x3), browser 30.
- 2026-11-30: Gift certificates (owner request: customizable, printed or emailed at chosen dates and times, a long-term liability, usable for appointments). Sold at checkout for any amount ($50/$75/$100/$150 shortcuts) with recipient, from, message and one of four designs; print (branded printable certificate) or email now or at a date and time (sent by the background job, once); unique GFT-XXXX-XXXX-XXXX codes (no look-alike characters) stored encrypted with a keyed-hash lookup; used at checkout by code, in part or full, the rest kept; refunds of gift-paid visits restore the balance; void with optional refund; never expire; not taxed, not discountable, can't buy a certificate with a certificate. Sales shows sold (owed), used (earned) and outstanding; Gift certificates list. Owner classifies the liability as long-term; noted that an accountant may split current/long-term by expected use. Tests: core 103, API 111, browser 34.
