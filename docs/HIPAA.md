# HIPAA

SAS Business is designed so that a covered entity (a clinic, therapist and so on)
can use it in a HIPAA-compliant way. Software alone cannot make anyone compliant:
the business also needs signed agreements, policies and training.

**Until every item in "Before real patient data" is done, use fake data only.**

## Technical safeguards built in (45 CFR 164.312)

| Requirement | Where |
| --- | --- |
| Unique user identification | One account per person (`users`); no shared logins |
| Emergency access procedure | Break-glass: a provider opens another provider's client for up to 4 hours after a reason, a tick box and their password (and two-step code); owners and admins are emailed (no client details), every view is recorded, and an owner or admin reviews each use (Activity log, Emergency access). See "Emergency access" below |
| Signed-in devices | Account and security lists each of the person's own open or PIN-locked sessions (device name such as "Chrome on Android phone", never the full User-Agent, and the address; both encrypted) and signs out any other one, or all of them; listing and each sign-out are audited (`session.list`, `session.revoke`, `session.revoke_others`) |
| Automatic logoff | 15 min idle, server-enforced (`resolveSession`); a screen that checks by itself on a timer uses `apiInBackground`, which doesn't count as activity (2026-12-22), with on-screen warning; with a PIN set, the session locks instead (nothing readable until the PIN; 5 wrong PINs or 12 hours end it) |
| Encryption and decryption | AES-256-GCM field encryption (`FieldCrypto`); TLS in transit. The data key can be changed without stopping the app: each value names its key, and the rekey job encrypts everything again with the new key (`docs/KEY_CHANGE.md`) |
| Audit controls | Append-only, hash-chained `audit_events` (one chain per business); Activity screen; a daily check of every chain, with an alert (log line for the operator's alarm, email to the business's owners and admins, Activity screen) and Check now |
| Integrity | GCM authentication on every encrypted field; audit hash chain |
| Return or destruction of PHI (BAA termination) | More, Your data: the owner downloads everything (one ZIP, after password and two-step code); closing the business deletes it all after 30 days (activity log kept, ids only) |
| Person or entity authentication | Argon2id passwords, two-step sign-in with a code emailed at each sign-in (required for health care; a code works once, for 10 minutes, 5 tries; only a keyed hash is kept; the email holds the code only), "remember this device" for 30 days (an httpOnly cookie, only its hash stored; the password is still needed; "confirm it's you" still needs a code; forget all from Account and security), lockout. Forgot password (2026-12-14): a link to the account's own address (same answer for unknown emails; only the token's SHA-256 stored; once, for 1 hour; links use PUBLIC_URL online); a reset signs out every session, forgets remembered devices (the two-step code is asked at the next sign-in), never signs anyone in, and emails a "password changed" notice; audited `user.password_reset_requested`, `user.password_reset` (ids only) |
| Transmission security | HTTPS only (HSTS); Secure cookies in production |
| Minimum necessary | Role permissions; bookkeepers never see PHI |

Tested in `apps/api/test/api.test.ts` and `apps/api/test/crypto.test.ts`.

## Rules for every new feature

1. PHI fields are encrypted, and lookups use a keyed hash.
2. Every read or change of PHI is audited (ids only, no PHI in metadata).
3. Every route checks membership and the narrowest permission.
4. No PHI in logs, URLs, error messages, analytics, push/SMS/email bodies, or AI prompts.
5. Any new vendor that could receive PHI needs a signed BAA first.

## Before real patient data (go-live checklist)

- [x] AWS account created; **BAA accepted in AWS Artifact** (2026-12-07, account 003063005374 only; any other AWS account that will hold PHI needs its own)
- [x] Only HIPAA-eligible AWS services used for PHI (2026-12-07: EC2/EBS, RDS, S3, KMS, Secrets Manager, CloudWatch, Systems Manager, CloudTrail, AWS Backup; stack `sas-business`)
- [ ] Root data key from KMS/Secrets Manager (not an environment file); key change practiced and scheduled (`docs/KEY_CHANGE.md`) (2026-12-07: key in Secrets Manager `sas/data-key`, read into memory at start; practice the key change after moving day)
- [x] Database encrypted at rest, backups encrypted, restore tested (2026-12-07: encryption and backups checked; 2026-12-23: restore test passed, repeat every 3 months, AWS_SETUP.md step 11.3)
- [x] TLS 1.2+ everywhere; `NODE_ENV=production` (Secure cookies) (2026-12-07: SSL Labs A+, TLS 1.2/1.3 only, HSTS 2 years; database refuses unencrypted connections, app connects with TLS 1.3 and a verified certificate)
- [x] Bedrock enabled for the AI coach under the BAA (2026-12-10, Claude Haiku 4.5) (or the coach stays on built-in guidance). 2026-12-10: policy `sas-bedrock` on the server role; owner to submit Anthropic's use-case form and switch the server (AWS_SETUP step 16b). The coach gets redacted text only (`redactPhi` on the question and on each earlier turn), the screen as a pattern with ids removed (`/clients/:id`) and the role; conversations are kept on screen only, never stored; audit `ai.coach` records provider and the redaction count.
- [ ] Email/SMS provider covered by a BAA, and messages carry no PHI (2026-12-07: email by Amazon SES; 2026-12-10: texts by AWS End User Messaging; both under the AWS BAA. Texts start once the toll-free registration is approved. Still open: emails carry client and service names, allowed with the BAA'd provider; review what each message says)
- [ ] Payment processor (Stripe/Square) for POS, so card data never touches our servers (PCI). 2026-12-07: Stripe chosen; used for gift certificates sold online. Card numbers are typed into Stripe's own form (Stripe.js, loaded only on the `/gift/` page, which alone has a Content-Security-Policy allowing Stripe); the app sends Stripe amounts and its order id only (no names, emails, messages or health details). Processing a payment doesn't need a BAA (HIPAA's payment exemption, section 1179), and a gift certificate purchase carries no health information. Each business connects its own Stripe account; the secret key is encrypted with FieldCrypto and never sent back. In-person card payments at checkout still to do.
- [x] Bank account (ACH) and Cash App Pay online (2026-12-22): paid through the business's own Stripe account like cards; Stripe gets amounts and our ids only. The "bank payment didn't go through" emails carry the business, an amount and an invoice number or "membership payment" only.
- [ ] Live bank connection (2026-12-17): Plaid and Stripe Financial Connections have no BAA with us, so it is off for every business where HIPAA applies (statement upload instead). Before turning it on for health businesses: a provider that signs a BAA, or a written decision that bank lines carry no PHI.
- [x] Log retention ≥ 6 years for audit and security records (2026-12-07: archive bucket Object Lock compliance 6 years; CloudTrail bucket kept 6 years; app logs 90 days, no PHI) (activity log: recent months in the database, older months archived encrypted to an S3 bucket with Object Lock, see ARCHITECTURE.md; CloudTrail and CloudWatch exports likewise)
- [ ] Penetration test and vulnerability scanning
- [x] Written risk analysis (164.308(a)(1)): version 1 signed by the owner (security and privacy officer) 2026-12-06, on paper and in the private doc; keep 6 years, review yearly (next 2027-12-07)
- [ ] Security policies, incident response and breach notification plan (2026-12-23: written, in a private document; the owner still has to sign the sign-off)
- [ ] Workforce training; named security and privacy officers (2026-12-23: officers named and training record filled in by the owner; three sections added afterward still to read)
- [ ] BAA with customers who are covered entities (SAS Business acts as their business associate) (2026-12-24: wording reviewed by the owner's attorney and built in: `packages/core/src/hipaa-agreement.ts`, PDF `docs/legal/No-SAS-Business-BAA.pdf`. Where HIPAA applies, the business's owner signs electronically before the first client goes in; one with clients already is asked the next time its owner opens the app. Signatures and the exact wording are stored encrypted, can't be changed or deleted, are kept after a business is deleted, and are logged with ids only. **Starts when the owner fills in the legal name, mailing address and signer on the admin page**)
- [ ] Legal review by a HIPAA attorney

## Still to build

- Admin view of team members' sessions with remote sign-out (each person can already see and sign out their own devices)

## Emergency access (break-glass)

Each provider sees only their own clients. When that stands in the way of care (covering for a
colleague who is out, a client who needs care right now), a provider (owner, admin, manager or staff;
never the front desk or a bookkeeper) can open another provider's client from More, Emergency access
(search by at least 3 letters of the name) or from a "Busy" visit on the schedule.
- They choose a reason (covering for the provider, the client needs care now, the client asked and the
  provider can't be reached, or another reason they write down), tick that they need it for the client's
  care, and type their password and two-step code. A wrong one is refused and audited.
- The client's whole record opens to them for **4 hours** (`EMERGENCY_HOURS`), or until they or an owner
  or admin end it. It is not extended by opening again. It never makes them the client's provider, so
  they can't change who the client shares with.
- The note is optional (required for "another reason"), asks for no health details, and is stored
  encrypted (`emergency_access.note_enc`).
- Owners and admins (other than the person) are emailed from the business's mailbox: who, when and
  the reason, never the client or anything about health.
- Searches, starts (with denied attempts), ends, the review list and reviews are audited
  (`emergency_access.find`, `.start`, `.end`, `.list`, `.review`) with ids, counts and the reason code
  only; a client view during emergency access carries `emergencyAccessId`.
- Activity log, Emergency access: each use with who, when, why, how long, and how many times they
  opened the client's information (views of the client, their notes and forms). An owner or admin marks it
  appropriate or for follow-up; a person's own use is reviewed by another owner or admin when there is one.
  The reviewer sees the client's name only if they may see that client; otherwise the client's provider.

## Email reminders

Reminders are sent from the business's own mailbox (SMTP) and say only the business name, the date
and time, and a phone number: never the service, notes or anything about health. The client's name
and email still pass through the email provider, so for a covered entity the provider should sign a
BAA (for example Google Workspace, not a free Gmail account). The SMTP password is stored encrypted
and never returned by the API; send errors are redacted before they are logged.

## Clients cancel or change a visit by link

Confirmation, reminder and "your appointment is now" emails carry a private link that lets the
client cancel or move that one visit, up to 24 hours before it (owner's rule, `CLIENT_CHANGE_HOURS`).
- The link's token is random (32 bytes), sits after "#" (so it never reaches server logs or other
  sites), travels to the API only in request bodies, and only its SHA-256 is stored (`visit_links`).
- One live link per visit; it stops working when used, when the visit starts, when staff move or
  cancel the visit, or when a newer link for it is sent. Public endpoints are rate-limited.
- The page shows only the business, date, time, length and the provider's first name: no client
  name, service or health details. A move stays with the same provider (no new access to the client).
- A repeating series is never stopped from the link: only that one date changes.
- The business is told by email from its own mailbox with no client name or service: only the date,
  time and provider. Client and business emails follow the email rules above.
- Each change is audited (`appointment.client_cancel`, `appointment.client_move`, `visit_link.create`)
  with ids only and no signed-in actor.
- Links are only put in emails when the app has an address clients can open (the hosted address, or
  in development one learned from staff).

## Client portal

Clients sign in at `/portal/<booking page name>` (off until the owner turns it on in Online booking)
to see their own appointments, receipts and forms due, pay what they owe, and to choose their emails.
- Sign-in is a 6-digit code emailed to the address the business has on file: it works once, for 10
  minutes, 5 tries, a new one after 30 seconds. The answer is the same whether or not the email is on
  file. Only keyed hashes of the email and the code are stored (`portal_codes`); the email holds the
  code only. Codes are sent from the business's own mail account (SES under the BAA online), else the
  install's sender.
- The session cookie (`sas_portal`) is random, httpOnly, SameSite=Strict, sent only to `/api/portal`;
  only its SHA-256 is stored (`portal_sessions`). It ends after 30 minutes without activity, after
  8 hours, on sign out, or as soon as the business removes or changes that email.
- A session sees only the clients of that one business whose email matches: their visits (date,
  time, service, the provider's first name), forms due, receipts (date, total, item names) and
  contact choices. Never SOAP notes, form answers or anyone else. Everyone sharing one email address
  (for example a parent and child) is shown together; that address's owner already gets their emails.
- Changing or cancelling goes through the same private visit link as in emails (24-hour rule); forms
  through a one-day forms link. Clients can change their phone number and email choices.
- **Workouts from the portal (2026-12-23):** the portal shows the session's own clients who may use workouts their
  program's next day, the date and exercises of their last workout (never the numbers) and how many trainer answers are
  new. **Open workouts** makes a second random cookie (`sas_workout_portal`: httpOnly, SameSite=Strict, sent only to
  `/api/workouts/<gym>`, only its SHA-256 stored) tied to that portal session, so it ends with it: 30 idle minutes,
  8 hours, Sign out on either page, the portal turned off, or the email changed. Signed in this way, the person's name and
  program are not kept on the phone for use without signal; only sets not sent yet are, with ids and no name. Logged as
  `portal.workouts_view` and `fitness.phone_sign_in`.
- **The membership from the portal (2026-12-23):** whoever pays sees a summary and opens the full page with a random key that
  works only as long as that portal session (`member_portal_links`: only its SHA-256 is stored; checked on every request, also
  that the person who pays still has that email). It goes after "#", so never to a server log. Others on the plan see the plan's name, its
  status and their own check-in code only. Logged as `portal.membership_view` and `membership.portal_open`. The lasting links in
  emails and at the desk are unchanged.
- **Gift certificates from the portal (2026-12-23):** the sale goes on the buyer's own record (`online_gift_orders.client_id`).
  They see gifts they bought: who for, amount, and whether it was sent; never the code, what was spent, or an address the team
  changed later. Everyone sharing the sign-in email sees them, as with receipts. Sending again goes only to the address on the gift, 3 a day at most. Logged as `portal.gifts_view` and `gift.send`.
- **Classes, packs and memberships while signed in (2026-12-23):** go only on the session's own clients' records; name and
  email come from the record, not from what was typed. An id sent without the portal's sign-in is ignored.
- Part 2 (2026-12-13). **Paying:** unpaid invoices (incl. QuickBooks carried-over balances) open the
  invoice's own pay page; no-show and late-cancel fees are paid in the portal through the business's
  own Stripe account. Stripe gets amounts and our attempt id only (`portal_fee_payments`); the sale is
  recorded once, after Stripe says it succeeded; if staff changed the charges meanwhile, the card is
  refunded in full. **Receipts:** only the session's own clients' sales; PDF download (no-store) or
  emailed to the client's own address on file. **Email change:** a code to the new address (keyed
  hashes only; the new address is encrypted until confirmed, `portal_email_changes`); a new address
  already on file for someone else is refused; everyone on the page moves together; other sign-ins
  with the old address end, and the old address is told (masked new address, no details).
- Portal links in confirmation, reminder, invoice, receipt and first-visit thank-you emails name the
  business only (`/portal/<booking page name>`), never the client.
- Refunds (2026-12-14). Owners and admins refund a portal fee payment from its receipt, in full or
  in part, back to the card through the business's Stripe account (an amount and our ids only); the
  card surcharge goes back in proportion; once all of it is back the fees are marked waived. The
  client is emailed the updated receipt at their address on file. Audited `portal.fee_refund`
  (amounts only).
- Online booking deposits (2026-12-14). Paid by card on the business's own Stripe account when a
  client books online: Stripe gets an amount and our deposit id only (`booking_deposits`), no name,
  service or time. The money is recorded as the client's account credit (method `card_online`);
  refunds (cancelled in time) and the "Kept deposit" receipt (late cancellation or no-show) use the
  same ledger. Audited with ids and amounts only (`booking.deposit_paid`, and the cancel and no-show
  events' `depositKeptCents` / `depositRefundedCents`). A refused booking (a fee owed) answers with
  the same fields as a booking and charges nothing.
- Invitations (2026-12-14). **Testing** (`businesses.portal_testing`): only an email address whose
  client was sent an invitation can get a code or keep a session (others get the same answer as an
  unknown email), and the portal link is left out of every other email and off the booking and
  business pages. Invitations (`portal_invites`) are sent from the business's own mail account; the
  email names the business and links to the sign-in page only (no visit, service or health details).
  The optional personal note is typed by staff with a "no health or visit details" hint, sent once
  and never stored. "Invite all clients" (owner only, portal on for everyone) emails each address not
  yet invited once, through the background job. Audited: `portal.invite_sent` (client id; whether a
  note was added) and `portal.invite_all` (a count).
- Booking while signed in (2026-12-23). The booking page gets the session's own clients' name, email and
  phone from `/api/portal/:slug/booking-details` (never through the address; nobody signed in is an empty
  list), and books or joins the waitlist under `/api/portal`, only for a client in that session (anyone
  else's id is a 404). The public booking address ignores a client id. A provider who can't see the record
  gets it only with the client's OK, kept in `client_access` (`shared`, source `booking`) and audited
  `client.sharing_update` (ids only); until then nothing is booked. The forms link goes only to the email
  on file, whatever address is typed. Audited `portal.booking_details`.
- Audited with ids only: `portal.code_sent`, `portal.login` (success and failure), `portal.view`,
  `portal.contact_update`, `portal.invoice_pay_link`, `portal.fee_payment`, `portal.receipt_view`,
  `portal.receipt_download`, `portal.receipt_email`, `portal.email_code`, `portal.email_change`
  (never an address), `visit_link.create` and `intake.request` (source `portal`). Public
  endpoints are rate-limited. Hash columns are never in "Download all data".

## Intake forms

Health history and consent answers, and the typed signature, are encrypted (`intake_forms.content_enc`,
`signature_enc`) and can never be changed or deleted (database trigger); a newer form is added instead.
The consent wording the client agreed to is copied into the signed form, so later edits never change it.
Only the signing date is plain, so the schedule can say "forms needed" without decrypting anything.

The client's private link carries a random token after `#` (`/intake#<token>`): browsers never send that
part to the server, so it is not in URLs the server sees, logs or referrers; the page sends it in the request
body. Only the token's SHA-256 is stored. A link works once, expires (7 days by default; a front-desk
session after 2 hours), can be stopped, and its page shows no client details. The emailed link says only
the business name and that forms are waiting. Opening, sending, listing, viewing and requesting forms are
all audited with ids only. Staff need `phi:read` to see forms and `phi:read` + `schedule:write` to ask for
them; bookkeepers cannot. Practices covered by HIPAA can turn on a Notice of Privacy Practices
acknowledgment (Intake forms settings); the notice itself is the practice's own document.

Booking confirmations and reminders include a fresh single-use forms link only when the client still needs
forms for that visit (owner can turn this off). The link's address is the hosted `PUBLIC_URL`, or in development
the address learned from signed-in staff's successful requests: never from a public page's headers,
so nobody outside the business can make emails point somewhere else. Only one automatic link per client
is live; staff-made links are not touched. The wording stays general ("please fill in your forms").

Only where they belong (2026-12-24). Businesses outside health care start with Intake forms, SOAP notes and Statements
for insurance off (More, Modules), so their clients aren't asked for a health history they don't need (minimum
necessary). A health provider joining, or HIPAA set to Yes, turns them on. Off never deletes or hides what was already
signed or written.

Personal training forms (2026-12-23). The client's personal training form is one more `intake_forms` kind
(`training`), encrypted, locked and audited like the rest. The trainer's visit form (`training_visits.content_enc`) and
its additions are encrypted; a database trigger refuses changes to a finished form. The same people as SOAP notes can
see it (the client's own providers; never the front desk), and `training_visit.create`, `.view`, `.update`, `.finish`,
`.addition` and `.delete_draft` are audited with ids and counts only. The client's own view (portal and Workouts,
`portal.training_view`) has the exercises, the plan for next time and homework, never ratings, pain, measurements or
notes. Measurements are refused for anyone under 18. Personal
training clients also sign their own consent (`training_consent`, 2026-12-24), worded for training, with the Notice of
Privacy Practices box when it's on; the business's wording is kept in `businesses.intake_training_consent_text` (not
client information) and copied into each signed form. It asks about sharing with every provider only if the client
never answered that, so signing it can't undo an earlier answer.

Beauty form and patch tests (2026-12-24). The beauty form is one more `intake_forms` kind (`beauty`; allergies, skin and
health, medicines, reactions, signed consent), encrypted, locked and audited like the rest and seen by the same people
(never the front desk). The last patch test (`clients.patch_test_enc`) is encrypted; `client.patch_test_view`, `_save`
and `_remove` are audited with ids only. The front desk is told only that a patch test is needed; a reaction reads as
out of date. Emails never mention the form's answers or the patch test.

Job addresses (2026-12-24). `client_addresses` (name, address, access notes) and `invoices.work_address_enc` are encrypted.
Access notes show only to the owner and the staff on that client's visits, and are never emailed or printed. Directions
gives the phone's map app the address only, never a name or why someone is going. Adding, viewing and changing are audited with ids.

Estimates (2026-12-24). What the work is, where, the message, the name typed and the reason for a no are encrypted
(`estimates`, `estimate_lines`). The client's link has its key after `#`, so it's never in a server log; the key is stored
encrypted and looked up by a keyed hash, and works only for that estimate. The client's email holds the business, number
and total, with the estimate as a PDF; the owner's email names no one. Stripe gets the deposit amount and our ids. Seeing or
changing one needs the same access as invoices. Audited as `estimate.*`, ids and amounts only.

Lessons (2026-12-24). Lesson notes, practice and the private note (`lesson_visits`) are encrypted; only the student's own
teachers and the owner read them. The parent sees what was covered and the practice in the portal, never the private
note. Attendance and the missed choice are visible to the front desk. The parent link shares the parent's phone and email
with the student's record. Levels (`client_levels`) hold a level and a date.

Intake extras (2026-12-14). The owner's own questions are stored plainly on the business
(`businesses.intake_questions`): they are the business's wording, not client information. A client's
answers are stored inside the encrypted health history, with the question wording copied in, and are never
put in the audit log. A drawn signature is pen strokes (numbers only, checked by the server, so it can't
carry markup) kept inside the encrypted signature; `intake.submit` records only whether it was typed or
drawn. Anyone who can't draw can type their name instead. SOAP note templates for chiropractic, physical
therapy and acupuncture change only which fields a note has; notes stay encrypted, signed notes stay locked,
and who may see a note is unchanged.

Body map (2026-12-20). Marks (pain, tension or knot, trigger point, numbness or tingling, each with an
optional short note and a spot on the drawing) and freehand lines are stored inside the encrypted SOAP note;
the client's own marks (pain, tension, numbness) inside the encrypted health history. The server checks every
mark and line (known areas and kinds, numbers on the drawing only, size limits). Showing last visit's map and
the client's form marks beside a new note goes through `GET /notes/:id/compare`, which needs the same full
access to the client as the note itself and records `note.view` / `intake.view` (ids only, `for: compare`)
for each record it reads. No mark or note words go into the audit log.

A new note filled in from the client's form (2026-12-22). When a provider starts a note and the client's
latest health history is new since their last note of that specialty, the server copies the client's marks and
two answers (what brings them in, areas of pain) into the encrypted draft, with the form's date and the copied
words (`fromForm`, inside `content_enc`, set only by the server). It needs the same full access to the client
as the note and records `intake.view` (ids only, `for: fill_note`). A note holding only the client's own words
can't be signed.

Insurance on the intake form (2026-12-22). Only where Insurance billing is on. The client's details, insurance,
accident and the permission they agreed to (with its wording) are encrypted like every signed form; photos of
the cards are encrypted files (`intake_cards.file_enc`), JPEG only, at most 4 per form, opened only through a
signed-in, checked address. Nothing reaches the client's coverage or claims until a person compares it with the
card and taps OK. The front desk may do this (it has no diagnosis, note or claim in it); the bookkeeper may not.
Clients already on file can have it filled in: the link alone shows only that something is on file; the date of
birth must match, with 5 tries per link and a limit per minute. Diagnoses and services picked in a SOAP note are
inside the encrypted note; signing copies them into an encrypted draft claim, never sent by itself. Activity log
(ids only): `intake.prefill`, `intake.insurance_view`, `intake.insurance_use`, `intake.insurance_set_aside`,
`intake.card_view`, and `insurance.claim_create` (`from: note`).


Start from last visit (2026-12-20). A draft note can be filled in from the client's latest signed note of the same specialty. It is offered only to people who see the client's whole record (the same check as the note), the copy stays inside the encrypted note, and reading the earlier note is in the activity log (`note.view`, for start_from, ids only).

Sales in progress (2026-12-20). A sale being entered is saved on the server, never in the browser's storage: its details (lines, payments, gift certificate notes) are encrypted in `sale_drafts.data_enc`; only the client id, the total and who started it are plain, for the list. Only people with the sales permission see them, a provider only for clients they can see. They're thrown away when the sale is finished or after 7 days untouched. Listing, opening, saving and throwing away are in the activity log with ids only.

SOAP notes on a phone (2026-12-20). A draft note is saved on the server as it's typed (encrypted as
before, never in the browser's storage); every save is in the audit log as `note.update`, those made as you
type with `auto: true`. Quick phrases are each provider's own, encrypted in `note_phrases` (reads and changes
logged with ids and a count). "Notes to finish" lists only the person's own visits whose client they see in
full (`note.to_finish_view`, with the count). There is no
notes email (removed 2026-12-21 at the owner's request; the reminder is in the app only). The voice typing
tip warns that the phone's keyboard, not this app, turns speech into words and some phones send the sound to
Apple or Google to do that, so it says to leave out client names; the app itself sends nothing anywhere new.
The only things kept in the browser are two on/off choices (the tip seen, one part at a time).

You're booked (2026-12-20). After online booking the page shows the visit and Add to calendar. The calendar file
downloaded on that screen names the service, and is made in the client's own browser (it never goes to a server).
The calendar files in the confirmation and reminder emails, and the Google Calendar link (its text goes to Google),
say only "Appointment with <provider> at <business>", the time, the business address and the phone: no service, no
client name, and no change or cancel link (that link works like a key). The response to the booking carries ids,
the provider's name and the time; the forms link is shown on the screen only to a client this booking added (never
when the match came from a phone or an email already on file, so typing someone's phone can't open their forms).
A booking refused for an unpaid fee now says "We couldn't book this online" (owner's choice, 2026-12-20), never
why: the reason goes only by email to the address on file.

Card, charge later (2026-12-20). When card payments are down, a sale can be finished with "Card, charge later" for a chosen client who has an email or phone, with a reason picked from a list (no free text). `later_charges` holds ids, the amount, the reason and how it was paid; a check number is encrypted (`reference_enc`). The pay link is a card request (`/card/<token>`, token encrypted and looked up by hash, 14 days): its page shows only the business and the amount, as the QR card payments do, and Stripe gets only the amount and our id. The client's email has the business, the amount, the link and the business phone: no name, service, date or anything about the visit. The owner's morning email has a count and a total only, with a link to Sales. The list shows client names only to people who may see health information and only for clients they can see (another provider's client shows as "Another provider's client"). Listing, making or emailing a link and marking paid are in the activity log with ids only (`later_charge.list/link/email/paid/reminder_sent`).
Campaign reports (2026-12-22). Who a campaign went to and when is shown to people who send campaigns (`marketing:write`), only for clients they may see; opening it writes `campaign.report_view` with a count, never names.

Report a problem (2026-12-22). Anyone on a team can write to the No SAS Business admin. The form asks for no client names or health details; phone numbers, emails, card and Social Security numbers are taken out before saving (`redactPhi`), the message and answer are encrypted, and the screen's address is kept with every id, date and token taken out. Emails about reports carry a link only. Reading the list, reporting and answering are audited with ids and counts. Someone could still type a client's name, so the admin should treat reports as possibly holding PHI: read them only in the app and never copy them elsewhere.

Service notices (2026-12-22) hold only which service failed and when. Insurance billing (2026-12-22): coverage, billing details, diagnoses, services and notes on answers are encrypted; amounts, dates, status and which insurer are plain. Only people with full access to the client see claims, never the front desk or bookkeeper; every view, print and change is audited with ids only; file names have the claim number, not the client. Nothing is sent to an insurer by the app. Time clock (2026-12-22) holds staff working times, nothing about clients; people see their own, owners and admins everyone's (audited), and every tap and correction is audited.

Review requests (2026-12-20). The review email is a marketing email (only clients who said yes to specials and news, with the mailing address and unsubscribe) and carries no visit or health details: the business's own wording, the client's first name and the review link. Deciding who is asked reads visit dates, no-shows and money owed inside the app only; the send log keeps client ids, the kind and the visit date (no names or addresses). Reading the client's Reviews panel, Don't ask, and sending by hand are in the activity log with ids only.

Statements for insurance (2026-12-14). A client in the portal can make a statement (a superbill) of their
own services: dates, services, providers and what they paid, with their name and date of birth. It is built
only for a client in the signed-in portal session (anyone else's id is a 404), shown or sent as a PDF with
`no-store`, and never emailed. The dates are query parameters; the client id in the URL is an opaque id,
not health information. `portal.statement_view` and `portal.statement_download` record ids and the number
of lines only. The business's tax ID is encrypted (`statement_tax_id_enc`); NPIs and license numbers are
public provider identifiers and are stored plainly; changes are audited as `statement.settings_update`
(count of providers only).

## Accounting extras

Receipt photos and PDFs are stored as encrypted files (AES-256-GCM, key derived from `DATA_KEY`), recognized
by their content, shown only to roles with finance access, and every view is audited. Mileage trip purposes
("home visit") can point to a client, so they are encrypted like expense vendors and notes.

**Pictures of payments (2026-12-22).** A picture of a check shows a client's name and bank account number, so `payment_photos.file_enc` is an encrypted file. Only people who can open the invoice (or the sale) and see its client can open, add or remove one; someone for whom the client's name is hidden (a bookkeeper on a sale, for example) isn't told there is one. Audited `payment.photo_add`, `payment.photo_view` and `payment.photo_remove` with ids and size only, opened with `no-store`, never in the client's PDF, emails, pay page or portal. The app makes pictures smaller before sending, which also drops where they were taken. They're in the owner's data download.

**Adults on someone else's membership book their own classes (2026-12-23).** In the client portal they see and change only their own class bookings, never the payer's or other people's, and nothing about payments. Being 18 is checked from the date of birth on their newest signed health history, or one they give once (`clients.birth_date_enc`, encrypted; only a yes or no leaves the server for the portal). Staff who may open the client see the date and can clear it. Logged with ids only as `client.age_check`, `client.update`, `class.member_view`, `class.book` and `class.cancel`. Class emails to someone who doesn't pay no longer carry the payer's membership link, only a link to that one booking.

**Birthdays from the intake form (2026-12-22).** The month and day of the date of birth are copied to the client's record (`clients.birthday_enc`, encrypted) for the business's birthday email; the full date stays on the locked form. The email has no health details and goes only to clients who get specials and news. The form says so when that email is on. Audited `client.update` (field name only) and `client.birthdays_from_forms` (counts only, once for each business). Whether this needs more than that is a question for the lawyer.

## Practice business (testers, 2026-12-17)
- A separate business with fake data only (fake names, example.com emails, 555-01xx phones, test SSNs), made by the No SAS Business admin; testers join it as owners and never see any other business. It never becomes the admin's never-billed business (plan status `practice`), so testers get no admin rights.
- Nothing leaves it: `mailSettings` returns nothing for it and reminders skip it (no email or texts to anyone), and `practiceGuard` refuses email settings, card payments, the live bank connection, social posting, door, calendar links and plan checkout there (`apps/api/src/practice.ts`).
- **View as client (2026-12-23):** in the practice business only, someone on the team who can already open a fake client (`requireMembership` `phi:read` and `requireClient`) opens that client's portal or workouts with no emailed code. The session is for that one client, never matched by email, and ends after 8 hours. Both pages check at every request that the business is a practice business, so such a session is worth nothing in a real one. Audited as `practice.view_as` (who, which client's id, which page). Real clients still sign in only with the code emailed to them.
- Audited with ids only: `practice.create`, `practice.seed` (a count of anything that didn't go in), `practice.reset` (the old business's id). Reset deletes the old practice business at once with `deleteBusiness`; its activity log stays, as for any deleted business.

## Team invitations

Invitation links carry a random token after `#` (never sent to the server or logged); only its SHA-256 is
stored. An invitation is for one email address and only an account with that email can accept it, so a
forwarded link is useless to anyone else; it works once and expires after 14 days. Each person signs in with
their own account (no shared logins), with the narrowest role that fits (staff by default; bookkeepers see no
client details). A health-care specialty joining a business turns on the health-care rules for it (two-step
sign-in required). Invites, joins, role changes and removals are audited with ids, role and specialty only.

## PIN lock

Automatic logoff (164.312(a)(2)(iii)) is kept: after the idle time the server stops answering for the session.
If the person has set a PIN, the session is **locked** rather than ended: every signed-in request is refused
(`session_locked`) and the screen shows only the lock screen (first name), until the PIN is entered on that
same device. The PIN (4-8 digits, no repeats or straight runs) is stored as an Argon2id hash and can only be
set with the password. 5 wrong PINs end the session (password and two-step code needed again); every session
still ends for good after 12 hours. Public pages (a client's form on the front-desk device) keep working.
Locks, unlocks (and failed tries) and PIN changes are audited.

## Each provider sees only their own clients (minimum necessary)

Every role, the owner included, sees only the clients they provide care to (except through emergency access, above) (`client_access`, kind
`provider`: they added the client, the client booked with them online, they imported them, or an imported appointment named them as the provider) and clients who
agreed to share with them. Sharing needs the client's OK: a checkbox on their signed consent form (shown when
the business has more than one provider; the signed answer is kept with the form, and sets sharing with every
provider) or recorded on the client page by one of the client's own providers, who must confirm the client
agreed (chosen people, or everyone). Stopping sharing needs no OK. Every change is audited (ids and counts).
A client someone cannot see answers "not found" everywhere (details, contact, notes, forms, packages, fees,
changes to their visits, checkout); lists leave them out; sales, receipts, packages and email lists keep the
money but show "Another provider's client"; the schedule shows other providers' visits as "Busy" (time and
provider only). Booking a client with a provider who cannot see them is refused until the client agrees.
Online booking matches a returning client only among the chosen provider's clients; otherwise that provider
gets a separate record. A match by email is the person on file. A match by phone alone (a full 10-digit number)
books on that record but never writes the typed email onto it and never sends that record's forms link to the
typed address, since anyone can type a phone number (2026-12-10 review). Pay and card tokens and gift codes in a
request's address are hidden in the server log (`log-url.ts`). A booking held back by an unpaid cancellation or no-show
charge gets the same answer on the page as any booking ("check your email"); the client is told by email only at
the address on file, with no amount, so the page never shows who is a client (owner, 2026-12-10). Item names on sales and package
names are stored encrypted (`name_enc`, migration 080): they can name a treatment. At start the app encrypts names
stored earlier and removes the plain column (`src/encrypt-names.ts`). Upgrade (027): existing clients stay visible to the owner and to anyone who already
has appointments or notes with them. Staff can now add and edit their own clients (`phi:write`).

Waitlist (2026-12-11): an entry staff add names a client record and follows these rules (listed, offered and removed
only by those who see the client). An entry from the booking page has no client record until it books: what the
person typed is stored encrypted on the entry (`name_enc`, `email_enc`, `phone_enc`) and is seen by the provider it
asked for (everyone who takes bookings, when it asked for anyone) and the front desk. Booking an opening matches or
adds the client exactly as online booking does, with the same unpaid-fee rule. Offer emails carry only the business,
date and time; links are tokens after "#" with only their SHA-256 stored (`waitlist_offers`). Audit events
(`waitlist.*`) hold ids only. Openings posts and emails carry times and service names, never provider or client names.
Whether HIPAA applies is the owner's answer (`businesses.hipaa`, More → HIPAA, owner only, audit `business.hipaa_update`;
it starts from the business type: medical, massage and wellness Yes, others No; migration 086 set existing businesses
from `healthcare`). With No, everyone who takes bookings sees every waitlist entry (a client's page still opens only
for those who see the client). Nothing else changes with it: encryption, the audit log, provider privacy and email
wording stay the same for every business (owner, 2026-12-11).

Memberships (2026-12-11): membership tables are tied to clients (`member_accounts`, `membership_members`,
`membership_charges`, `membership_checkins`). Where HIPAA applies, a membership is seen only by those who see its
paying client (the client privacy rules; the front desk's limited view covers check-in); where it does not, by everyone
who sells (`sales:write`; lists also `finance:read`). Plans, settings and the waiver are the owner's (`business:manage`).
Check-in codes are stored encrypted with a keyed hash to find them (`code_enc`, `code_lookup`, redone by the data-key
change); the name a member types to sign is encrypted (`signed_name_enc`); each waiver version is kept
(`membership_waivers`) so the words each member signed are kept. Every read and change is audited (`membership.*`,
ids only). Member cards carry the business name, the person's name and the code; no plan or health details. Dues paid
at checkout are sale lines (kind `membership`, `membership_charge_id`), named by plan, encrypted like all item names.
Merging clients moves memberships; export and closing include them.

Membership card billing, the member's page and the Join page (part 2, 2026-12-11). Cards are typed into Stripe's own
form on the business's Stripe account; the app keeps Stripe's ids only (customer, saved card) plus "Visa ending 4242",
encrypted (`card_label_enc`), and the card kind for the surcharge. Stripe gets amounts and our ids (a customer's only
metadata is the membership or join id): never names, emails or phones. The member's page is opened by a private link
whose token is after "#" (never in a server log), kept encrypted with a keyed hash to find it (`link_token_enc`,
`link_token_lookup`, redone by the data-key change); staff can replace it. The page shows the business, plan, payments
and each person's name and check-in code, and is rate-limited. Someone joining online is kept encrypted until paid
(`membership_joins.details_enc`), then becomes clients of the owner (as online bookings belong to the provider booked);
the payer is matched by email among the owner's clients only. A freeze request's note is encrypted (`reason_enc`); the
page asks for no health details. Emails (welcome, receipt, failed payment, renewal reminder, freeze answer) carry the
business name, amounts, dates and the member's link only. Every read and change is audited (`membership.*`, ids and
amounts only; public actions with no user).

## Front desk (schedules for everyone, limited details)

A "Front desk" role (`front_desk`) is for someone who books, reminds and checks out for every provider. They
are not a provider (never own clients, not on the booking list). Until they sign the business's
confidentiality agreement in the app (typed name and "I agree"; 028: `staff_agreements`, append-only, keeps the
exact wording signed; `memberships.agreement_signed_at`), they see no client: other visits are "Busy". After
signing they see every client's name and contact details, the full schedule, intake forms status only (never
answers or cautions), and payments/checkout. They never see SOAP notes, form answers or health details (those
routes answer "not found"). A client they add belongs to the provider being booked. Changing someone to front
desk clears their signature (they sign again). The owner can change the wording (Team page); people who signed
keep the wording they signed, and the Team page shows who signed and when. Signing is audited
(`team.agreement_sign`, ids only). The default wording (`defaultStaffAgreement` in `packages/core/src/roles.ts`) has the business's name in it and covers the usual parts of a HIPAA workforce confidentiality agreement (what is confidential, minimum necessary, no clinical details, no sharing or social media, account and device security, reporting, monitoring, consequences, duty after leaving); it was written for this app, not copied, and the practice should have it checked.

## Ads (made in the app, posted or paid)
Ads hold business wording only (encrypted anyway, like designs). Nothing about clients goes to an ad platform:
- **No tracking pixels or tags.** The app never puts a Meta pixel, Google tag or other third-party tracking code on its pages (HHS guidance on online tracking technologies: on pages where people book health services, that can disclose PHI). Each ad's link carries a short code instead (`?ad=holiday-gift-cards-1fe5`); online booking stores which ad a booking came from (`ad_bookings`), inside the app only. The code says nothing about the person.
- **No client lists to ad platforms.** No Custom Audiences, Customer Match or lookalikes built from clients; the app has no export for it, and the Ads screen tells the owner not to upload one by hand.
- **Aimed by place and age only**, never by health interests or conditions; the screen says so.
- **Wording checks** (`adWarnings` in `packages/core/src/ads.ts`): lines that say or hint the reader has a health condition (Meta's personal-attributes rule), promised cures, a client quoted by name (needs written authorization), Google's punctuation and capital-letter rules. Warnings, not hard stops.
- Results come from what the owner types in from the platform (spend, views, clicks) and from the app's own booking counts; no platform receives anything back. Spend can be added to Accounting as an advertising expense (finance:write only); audit events hold ids, status and amounts only.

## Posting straight to Facebook and Instagram (2026-12-17)
Meta has no BAA with us, so posts hold business marketing only: what the business writes and the pictures it makes in the
design studio, never a client's name, photo or health details. The planner and the Facebook and Instagram screen say so;
nothing about clients is ever added to a post by the app. Each business's owner connects its own Page with Facebook's
sign-in (the app never sees the password). The Page token, Page and Instagram ids and names, the platform's App Secret, the
posting failure reasons and the picture waiting to go out are encrypted (the picture sealed as a file); Meta fetches the picture
through a link with a 24-byte secret, and it is deleted once posted. Every Meta call carries the app secret proof. Connecting,
choosing a Page, disconnecting, posting, scheduling, stopping and each result are audited with ids and which networks only
(`social.*`, `post.*`), never the caption. Failure emails to the owner name the reason, not the caption.

Data deletion (2026-12-17): the Facebook person who connected a Page is kept as their app-scoped id, encrypted, with a
keyed lookup hash (`fb_user_lookup`, redone on a data key change). Meta's data deletion request
(`/api/webhooks/meta/data-deletion`) is accepted only with a valid HMAC-SHA256 signature made with the App Secret; it
deletes that person's connections as Disconnect does. Only a SHA-256 of the random confirmation code, the times and a count
are kept (`social_deletion_requests`): no Facebook id, business or person. Audited as `social.data_deletion` with the
business id and the number of stopped posts only. The public page `/data-deletion` explains it and checks a code.

Better designs (2026-12-18):
- **Post link card choice** (2026-12-18): the link the Facebook picture opens is stored encrypted with the post
  (`marketing_posts.fb_link_url_enc`); the on/off choice is a plain flag.
- **Your photos** (`business_photos`): a photo could show a person, so each picture and its thumbnail is encrypted
  (`sealFile`). Only staff with `marketing:write` (owner, admins, managers) can list, view, add or remove them. Each is
  audited by id only (`photo.list` with a count, `photo.view`, `photo.add`, `photo.remove`). They're served with
  `no-store`, never by a public link. The studio says not to use photos of clients without their written permission.
  A design can only use the business's own photos (checked on save). Photos go in "download all data" as JPG files.
- **Built-in photos** (`apps/web/public/stock/`): free photos (Unsplash License, sources in `SOURCES.md`), with no
  client information.
- **Facebook link cards** (`social_link_cards`): with "Make the picture the link on Facebook", the post goes out as a
  link post. The card's page `/api/social-link/<id>/<secret>` gives Facebook the title and the design drawn wide, and
  sends people on to the business's page. It holds business marketing only (the design and a link the owner chose,
  http or https only), and the link, title and picture are encrypted anyway. It's kept after posting, because the post
  keeps pointing to it, and it's deleted with the business. Audited in `post.publish` as `linkCard: true`.

## Payroll

- Owner only (`payroll:manage`). Names, Social Security numbers (and contractor EINs, and a sole owner's own Social Security number used as the business tax ID), email, home address, the federal W-4 and the state withholding form (`state_w4_enc`) are FieldCrypto. SSNs are never sent back in full, only masked to the last 4 digits.
- Every view and change of a person or pay run is audited with ids only; no names, numbers or amounts in audit metadata.
- Payroll holds no client health information; pay runs read only counts and totals from checkouts (services, sales, tips) for the linked team member.
- Tax table approvals (`payroll_tax_approvals`) hold only the set id, revision, approver's user id and role, and time. The accountant (bookkeeper role, `payroll:taxes`) sees the tax tables and which states the business has employees in, never the people, their pay or their numbers.
- The business's own tax rates (`payroll_own_rates`) are business settings (state, name like "Philadelphia wage tax", rate, wage limit), not encrypted and holding no employee data; owners and the accountant edit them (`payroll:taxes`), audited with the rate id, state and kind only. Which picked rates apply to a person is kept in their encrypted state form.

## AI help with posts (2026-12-18)
- Write it with AI in the post planner and the design studio (`POST /api/businesses/:id/ai/post-ideas`, `marketing:write`: owner, admin, manager). The AI gets only the few words typed (run through `redactPhi` first) and the business's name, kind, state and whether it sells gift certificates. No client data is read or sent; the screen says to leave out client names and health details, and the AI is told never to include names (other than the business's) or health details and to make no medical claims.
- Claude on Amazon Bedrock under the AWS BAA, or the built-in ideas when it's off or fails (only the error's name is logged). Nothing is stored; the audit event `ai.post_ideas` has the provider, the kind and the number of redactions only. Shares the daily AI limit with Help and gift ideas.

## HR: new-hire packets (2026-12-18)

- Owner only (`payroll:manage`, the narrowest permission that already covers Social Security numbers and pay). Admins, managers and staff get 403. Shown in More for every business; payroll stays hidden for other businesses.
- Encrypted with FieldCrypto: the new hire's name, email and job title; every answer (`hr_packets.answers_enc`: contact, date of birth, emergency contact, W-4, state form, I-9 Section 1, W-9, pay method); the SSN or EIN (`tax_id_enc`, last 4 kept apart), bank routing and account numbers (`routing_enc`, `account_enc`), the signature, I-9 Section 2, the documents as they read when sent (`docs_enc`), the business's document wording and uploads (`hr_documents`), and every uploaded copy (`hr_files.file_enc`, sealed files). Dates, statuses and pay rates are plain for lists and reminders.
- The full SSN/EIN and bank numbers are never in a normal reply, only masked to the last 4; the owner's Show button returns them and is audited (`hr.reveal`, with which one). The new hire's link never sends them back either (a resent link keeps them when left empty).
- Saves partway (2026-12-22): what's filled in so far is kept encrypted (`hr_packets.draft_enc`) until it's sent, never the SSN or EIN, bank numbers or signature. It isn't in Download all data, and each save is audited with ids only.
- The new hire's link: a 32-byte random token after "#" (never sent to the server in the URL, so not in logs or referrers), sent in request bodies; only its SHA-256 is stored; 14 days; single use (claimed when sent); cancelling or a new link stops the old one. Rate limited. Uploads by the link: license or insurance only, 8 MB, photo or PDF checked by its bytes, 12 per person.
- Every read and change is audited with ids only (`hr.list`, `hr.packet_view`, `hr.link_open`, `hr.submit`, `hr.file_view`, `hr.i9_section2`, `hr.packet_approve` and so on); no names, numbers or answers in metadata.
- Emails: the new hire's email holds a link only (no pay, no tax details). The owners' expiry reminder holds counts only, no names. The practice business never emails.
- No client health information is in HR. Approving copies the person into payroll (the same checks as adding them there) and, for a contractor if asked, into Vendors as a 1099 vendor.
- State new-hire report link (2026-12-18): a plain link to the state's own site, opened in a new tab with no referrer; nothing about the person is in the address or sent to the state by the app. The owner enters the report on the state's site.
- Kept with the business: closing the business deletes it (cascade); "Your data" includes it; the data key change re-encrypts it (both find `*_enc` columns by themselves).

## HR: job offers (2026-12-25)

- Owner only (`payroll:manage`), like the rest of HR. No client health information.
- Encrypted with FieldCrypto: name, email, job title, the offer's details, the letter as sent, questions, answers and reasons for declining (`hr_offer_messages`), the signature and the attached PDF (sealed file) with its name. Dates, statuses and pay rates are plain, as for packets.
- The link: a 32-byte random token after "#", sent only in request bodies; only its SHA-256 is stored. Any change, answer or resend replaces it, and closing the offer ends it. It opens until 30 days after the answer, or 30 days after the answer-by date. Rate limited. An answer is saved only if the link is still the offer's current one.
- Emails: the person's email has a link and the answer-by date, never the pay or job. The owners' email says that someone answered, with no name, job, pay or message.
- Audited with ids only (`hr.offer_create`, `hr.offer_view`, `hr.offer_update`, `hr.offer_send`, `hr.offer_withdraw`, `hr.offer_delete`, `hr.offer_link_open`, `hr.offer_accept`, `hr.offer_decline`, `hr.offer_ask` and the file views). No new outside company receives anything.
- "Your data", closing the business and the data key change include both tables.

## Software subscriptions (software company module, 2026-12-12)
- Not health information: a software company's own subscribers (businesses and the people who pay), read from the company's own Stripe account. The module is off for health businesses unless turned on (`handlesPhi: false`), but customer identifiers are still protected the same way.
- Customer names and emails are FieldCrypto (`software_customers.name_enc`, `email_enc`); Stripe ids, amounts, dates, statuses and the billing state are kept as they are. The Stripe key is the business's existing encrypted key (`stripe_secret_enc`).
- Owner and bookkeeper only (`software:read`). Every read is audited (`software.view` with the report name and a count; `software.sync` with object counts; `software.export` with the list and row count), never a name, email or amount.
- Look only: the app only reads from Stripe (GET requests). Sync errors are kept in plain words chosen by the app, never Stripe's raw message (which can carry ids or keys).

## Text reminders (2026-12-10)
- Vendor: AWS End User Messaging SMS, under the AWS BAA. Each business texts from its own registered number (`businesses.text_number_id`, 2026-12-24).
- Text reminders by hand (2026-12-24, `hand_texts`): the app opens the person's own texting app with the words filled in and sends nothing itself; it keeps who tapped, the client's id, the day and times, never the words or number. The words hold no client name, service or health details. Only clients the person may see (`client-access.ts`); opening the list and each mark are audited with ids only. The text goes through the person's own phone company, like a call.
- Texting add-on (2026-12-24): `texting_addons.details_enc` and `note_enc` hold the applying business's own details (names, address, contact, EIN), encrypted; opening the admin's list and every step is audited with ids only. Stripe gets the business's id, amounts and counts of texts, never who was texted. AWS and the phone carriers get the business's application.
- What a text says: the business's name, the date and time, a change link or the business's phone, and the opt-out words. No client name, service or health details (`reminderText` in `packages/core/src/text-reminders.ts`).
- Consent: off until the client agrees (tick box on online booking, or staff tick it on the client page after the client says yes). When and how is kept (`text_ok_at`, `text_ok_source`); audit `client.text_consent` (ids only). A changed phone number turns it off; a STOP reply turns it off (audit `client.text_opt_out`).
- `text_log` keeps no phone numbers or message text; Recent texts (owner) is audited `text_log.list`. Errors keep the AWS reason code only.

## Importing from other programs

Files chosen on the Import page are read in the browser; only the rows the person imports are sent, over
the same encrypted, audited routes as typing them in (`*_enc` columns; audit events with counts and ids
only, never names). Only owners and admins import anything with client information (bookkeepers import
expenses only). Duplicate checks look only at the clients the importing provider can see; clients brought
in for another provider (a client list for them, or appointments naming them) become that provider's
clients, and the person importing doesn't gain access to them. Imported gift certificates keep their
codes, stored as encrypted text with a keyed lookup, unique within the business.

## Calendar sync

Outside calendars (Google, Apple iCloud, Outlook) get appointments through a private address. Those
services have no BAA on their free plans, so events say only "Appointment" (the whole-business calendar
adds the provider's first name; staff names aren't health information) and a link back to the app. Client
initials or names go out only after the owner confirms a signed BAA covers that calendar (stored and
audited); initials plus a date count as health information. Only the address's SHA-256 is stored; it
is hidden from server logs; each read is audited (counts only); it stops working when the person leaves
the business, loses the role, makes a new address or stops syncing. Coming in, a person's own calendar
address is stored encrypted and read only from Google, iCloud and Outlook over HTTPS; event titles are
stored encrypted and shown only to that person (others see "Busy").

Monthly billing (2026-12-11). A client billed monthly has a yes/no and two dates on their record (`bill_monthly`,
`bill_monthly_since`, `bill_monthly_done`): no health details. Invoice lines point to the visit (appointment id and date)
or the fee (visit outcome id) they bill; what a line says stays encrypted as before. The monthly draft's note ("Services
for <month>") is encrypted. The job runs with no user and audits `invoice.create` with ids, the month, a line count
and the total only; the client setting audits `client.monthly_billing_view` and `client.monthly_billing_update` with
ids and dates. Seeing or changing it needs the same access as invoices (client details plus finance).

Opening the door with Kisi (2026-12-11). Kisi has no BAA with us, so it gets no client information: opening sends
only the lock's id with the business's own Kisi API key (encrypted at rest, `kisi_api_key_enc`; redone by the data-key
change). Kisi records the opening under the business's own Kisi account, not the member. A member's phone location is
sent to our API, compared with the door's place and dropped: it is never stored, logged or audited. `door_opens` keeps
ids only (membership, member, staff user), how and whether it opened. Audit: `membership.door_open` (ids, and a reason
code when refused), `door.connect`, `door.disconnect`, `door.settings`, `door.test`. The member route is rate-limited
and takes the member's private link token in the body, as the rest of the member page does.

General ledger (2026-12-14, Replace QuickBooks part 1). The books hold amounts, dates, account names and ids.
Memos people type on journal entries are encrypted (`journal_entries.memo_enc`); client names are never put in
account names or automatic memos. Audits (`ledger.settings_update`, `ledger.entry_create`) record ids and
counts only. Reading needs finance:read; entries need finance:write; business type and closing the books are
owner only. 2026-12-16 (Books screens): the journal and general ledger show typed memos decrypted to finance:read
roles, so each read is audited (`ledger.journal_view`, `ledger.ledger_view`, ids and counts only); account changes,
undoing an entry and opening balances are audited too (`ledger.account_create`, `ledger.account_update`,
`ledger.entry_reverse`, `ledger.opening_create`). CSV downloads are made in the browser from what was shown. The
nightly books check logs only business ids when the books and reports disagree. 2026-12-16 (part 2): partners' and shareholders' names are
encrypted (`business_owners.name_enc`) and partnership capital accounts are named for them (business owners,
not clients); owner money notes are encrypted (`owner_money.memo_enc`); reading or changing owners and owner money
is audited with ids and counts only. 2026-12-16 (part 3, bank and cards): statement files are read in the
browser; only the lines (date, amount, description, the bank's line id) are sent. Line descriptions and rule words
are encrypted (`bank_lines.description_enc`, `bank_rules.text_enc`); a line's duplicate key is a keyed hash
(`crypto.lookup`), never the text. A description can name a client (a client's check or Zelle), so lines are
read only with finance:read and each read is audited (`bank.lines_view`, `bank.reconciliation_view`); importing,
sorting, matching, undoing, rules, reconciling and payout reads are audited with ids and counts only
(`bank.import`, `bank.line_sort`, `bank.line_match`, `bank.line_undo`, `bank.rule_delete`, `bank.reconcile`,
`bank.reconcile_undo`, `bank.payout_account`, `bank.payouts_read`). Reconciliation snapshots hold ids, dates and
amounts only. Stripe payouts are read from the business's own Stripe account (look only: no data is sent to
Stripe). Payout errors are kept in plain words, never Stripe's message. 2026-12-16 (part 4, bills and vendors): vendors are
businesses the practice pays, but their names, emails, phones and addresses are encrypted all the same
(`vendors.*_enc`), as are bill numbers and notes (`bills.number_enc`, `memo_enc`, `bill_repeats.memo_enc`). A
vendor's tax ID (SSN or EIN) is encrypted (`vendors.tin_enc`); only its last four digits are kept plain for showing,
and only the owner can see it whole, each look audited (`vendor.tin_view`). Bill photos and PDFs are sealed whole
(`bill_files.file_enc`, checked by their first bytes, 8 MB at most) and each view is audited. Vendors and bills need
finance:read to see and finance:write to change; every read and change is audited with ids, amounts and counts only
(`vendor.*`, `bill.*`). Due-date reminder emails go to the owners only and hold counts and totals, never vendor
names, with a link to the Bills screen. 2026-12-16 (part 5, assets and loans): asset names and notes and loan
names are encrypted (`fixed_assets.name_enc`, `note_enc`, `loans.name_enc`), since a name could point to a person.
Assets and loans need finance:read to see and finance:write to change; every read and change is audited with ids
and amounts only (`asset.*`, `loan.*`). Ledger entries for them carry no names. 2026-12-16 (part 6, QuickBooks import): the
QuickBooks reports are read on the person's device; only what they import is sent. Vendors brought over are
encrypted as in Bills (names, emails, phones, addresses, tax IDs, bill numbers); unpaid invoices are matched to
clients on the device and sent as client ids and amounts, with QuickBooks' invoice number kept plain (`invoices.import_ref`,
a number, not about the client). Owner and bookkeeper (finance:write); unpaid invoices also need phi:read (owner).
Each import and undo is audited with ids and counts only (`qb_import.*`). 2026-12-16 (part 7): the Accountant role is
look-only (finance:read and software:read; no phi:read, no finance:write): every report, the books and downloads,
never client names or health information; not a provider, so never booked or given clients. Quarterly estimated
taxes: each owner's filing status, other income, deductions, last year's tax and income are encrypted
(`est_tax_settings.people_enc`); payments are amounts and dates only. Seeing it needs finance:read, changing it
finance:write; views, saves and payments are audited with ids, the year, the quarter and amounts only (`est_tax.*`).
The reminder email goes to the owners only, 7 days before each due date, with the date and suggested amounts and no
names. 2026-12-17 (part 8, live bank connection): **only for businesses where HIPAA doesn't apply** (owner's
choice), because bank lines can name clients and neither Plaid nor Stripe Financial Connections is under a BAA with
us. The server refuses to start, finish or read a connection while the business's HIPAA setting is Yes, and the
daily job skips such businesses; health businesses keep using statement upload. What the provider sends is
encrypted: the bank's name, the item and account ids, account names and last four digits, the access token and the
read cursor (`bank_connections.*_enc`, `bank_connection_accounts.*_enc`; keyed hashes for looking up by id); line
descriptions as for statements. The provider's own line id is kept plain on the line (`bank_lines.provider_ref`,
e.g. `plaid:<id>`) to skip repeats; it says nothing about anyone. Seeing connections needs finance:read; connecting,
choosing accounts, refreshing and removing need finance:write; each is audited with ids and counts only
(`bank_link.view`, `.start`, `.connect`, `.accounts`, `.refresh`, `.reconnect`, `.disconnect`). Plaid's webhook is
unsigned, so it only marks the connection to be read with our own keys; it changes nothing else and tells nothing
back. No client data is sent to the provider: the Plaid user id and the Stripe customer reference are the business id.
The bank's sign-in runs on its own page (`/bank-connect`) with its own content security policy that allows only
Plaid's and Stripe's scripts and windows; every other signed-in page keeps the strict policy. The No SAS Business
admin chooses the provider and enters Plaid's keys (secret encrypted, `platform_settings.plaid_secret_enc`).

2026-12-17 (group class extras: class packs and class reminder emails). A class pack belongs to one client
(`class_packs.client_id`); the client's name and email stay encrypted on the client record. The pack's private link
works like a drop-in's booking link: the token is encrypted (`class_packs.link_token_enc`) and found by keyed hash
(`link_token_lookup`, redone on a data key change, as are drop-in booking links now); it is only ever in the
purchase email and the page address after `#`, which browsers don't send to the server or in referrers. Pack names
are the business's own (no client data); selling, sending the link and refunding need sales:write, except refunds
(members:manage: the owner or an admin); pack types are the owner's (business:manage). The desk's pack list follows
the client privacy rules (where HIPAA applies, only clients the person may see). Every view, sale, refund, expiry and
booking is audited with ids, counts and amounts only (`class_pack.*`, `class.*`). Stripe gets amounts and the pack id
only. Emails (purchase, 1 class left, 7 days before expiry, class reminders) go through the business's own mail
settings, carry no health information, and leave out the class's and the pack's names where HIPAA applies.

## Organizations booked more than once at a time (2026-12-17)
- `clients.multi_booking` is an on/off switch, not health information, so it is stored plainly. Turning it on or off needs phi:write and access to that client, and is audited (`client.multi_booking`, ids and on/off only).
- It only lifts the same-client clash for bookings by staff; a staff member or room is still never double-booked, and online booking keeps the usual rule.

## Workouts (2026-12-22)
Machine QR codes, logged sets and "This hurts" (plan: `docs/FITNESS_PLAN.md`). What someone lifted and where it hurts are treated as health information.
- **Encrypted:** each set's numbers (`fitness_sets.set_enc`), the sore spot and note (`fitness_hurts.detail_enc`), and the words of a broken-machine report (`fitness_broken.note_enc`, in case someone types more than the machine's problem). The exercise list, photos and swaps are the business's own words about machines. A machine's QR code and address hold two random codes, never a person.
- **Who sees it on the team:** the person's trainers (`fitness_trainers`) and the owner; checked on the server for every request, and anyone else gets "not found". A "This hurts" from someone with no trainer also goes to admins and managers, without a link to the workouts. Everyone on the team sees broken machines, which name no one. The owner, admins and managers choose trainers; a provider can only add or remove themselves, and only for a client they can already see. Being a trainer opens workouts only, not notes, visits or contact details.
- **A member's phone** signs in with a 6-digit code emailed to the address on their client record (10 minutes, 5 tries, once), and gets the same answer whether or not the email is known. The owner chose "once per phone" (2026-12-22), so it stays signed in until unused for 365 days, unlike the client portal's 30 minutes. To make that safe the cookie reaches only `/api/workouts/<gym>`, is unreadable by scripts, and shows the person's own workouts, progress and check-ins, and first names only. It stops working when the business changes the client's email or archives them, or when the member signs out.
- **On the phone:** sets and sore spots logged with no signal wait in that browser's storage, not encrypted by the app, until the server has them (at most 14 days), and signing out deletes them. The kept copy of the page holds exercises, first names and the person's program (deleted at sign-out). The service worker (`apps/web/public/workout-sw.js`, only for `/workout/`) keeps the app's own files and never an answer from the server.
- **Videos** open in a new tab and are never embedded, so the video site isn't told who is on the page, or which page sent them.
- **Email:** the sign-in code, and a message a trainer or the owner chooses to send to someone who's slipping away. Its ready wording says nothing about workouts or health, the screen says to leave health out, it goes only to people who get marketing emails, and it says how to unsubscribe. Reports and check-ins are never emailed: Home says how many reports there are, and the details are in the app.
- **Programs:** encrypted for each person (`fitness_plans.program_enc`). The AI draft gets only four menu choices (goal, level, days a week, minutes) and the business's exercise list: there is no box to type in, so nothing about a person can be sent. Nothing is given to anyone until the trainer saves it.
- **Goals, measurements and weekly check-ins** are encrypted (`fitness_goals.goal_enc`, `fitness_measures.body_enc`, `fitness_checkins.answers_enc`) and seen by the person, their trainers and the owner.
- **Progress photos** are encrypted files (`fitness_photos.file_enc`), redrawn on the phone first, which drops where they were taken. Only the person adds or deletes them. No one on the team sees them, the owner included, until the person chooses them by name; access ends when that trainer stops being their trainer. They're left out of the business's data download, and each viewing is logged.
- **Under 18:** no measurements and no photos, refused on the server for everyone. The team marks it on the client's page, or the person says so when asked before their first one; marking it deletes any there were, and only the team can undo it.
- **Notes between trainers and therapists** (`fitness_notes.note_enc`): only while the client's OK stands (`fitness_notes_ok`: given on their phone, or written down by the team with who did it), and only for the client's trainers and providers who already see the client's whole record. Taking the OK back hides the notes at once. Separate businesses can't share: that needs the client's signed permission.
- **Workout videos (2026-12-23):** two kinds. *Exercise clips* are the business's own and public to anyone who scans the machine; the screen says to leave members out. *Form checks* are health information: a member films a set for one trainer they pick (or the owner). Only the two of them see the video, the note and the reply; the owner doesn't unless picked, and access ends when that trainer stops being theirs. 18 or older only: marking someone under 18 deletes their videos.
  - Each video is cut to a smaller copy on our own server and everything the phone wrote in it (place, title) is taken out; the original is deleted. It's then encrypted with the app's data key before it's stored, in a private bucket that is encrypted again (`sas-business` KMS key). Files are named by a random id, have no address anyone can open, and are only served through the app after a check of who is asking.
  - Kept 90 days (closed that day even if the job is late), or until the member deletes it; the written reply stays. The bucket keeps no old versions, so deleted means gone. Any way a video's record goes (deleted, under 18, a year after leaving, the business closed) lists the file for deletion by a job.
  - Sending, each viewing, the reply and deleting are in the activity log (`fitness.form_check_*`), ids only. The email to the member says only that someone wrote back. Videos and what's written in form checks are left out of the business's download, and the download says so.
  - On the Schedule (2026-12-23): the box shows only how many videos wait for the person signed in, no names. The Workouts button on a visit shows only to that client's trainers and the owner, and the page it opens checks again. Time set aside for videos holds a weekday and times, nothing about a client.
- **After someone leaves:** they can look and download, not add. A year later a job deletes their workouts, photos, goals, measurements, check-ins and form checks (`fitness.former_member_deleted`); coming back before then starts the year over. Notes between trainers and therapists stay with the client's record.
- **Activity log:** `fitness.*`, ids and counts only.
