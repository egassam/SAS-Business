# HIPAA

SAS Business is designed so that a covered entity (a clinic, therapist and so on)
can use it in a HIPAA-compliant way. Software alone cannot make anyone compliant:
the business also needs signed agreements, policies and training.

**Until every item in "Before real patient data" is done, use fake data only.**

## Technical safeguards built in (45 CFR 164.312)

| Requirement | Where |
| --- | --- |
| Unique user identification | One account per person (`users`); no shared logins |
| Emergency access procedure | Planned: owner break-glass access, audited |
| Signed-in devices | Account and security lists each of the person's own open or PIN-locked sessions (device name such as "Chrome on Android phone", never the full User-Agent, and the address; both encrypted) and signs out any other one, or all of them; listing and each sign-out are audited (`session.list`, `session.revoke`, `session.revoke_others`) |
| Automatic logoff | 15 min idle, server-enforced (`resolveSession`), with on-screen warning; with a PIN set, the session locks instead (nothing readable until the PIN; 5 wrong PINs or 12 hours end it) |
| Encryption and decryption | AES-256-GCM field encryption (`FieldCrypto`); TLS in transit |
| Audit controls | Append-only, hash-chained `audit_events` (one chain per business); Activity screen; a daily check of every chain (`audit-check.ts`, `AUDIT_CHECK_HOURS`) with an alert, and Check now on the Activity screen |
| Integrity | GCM authentication on every encrypted field; audit hash chain |
| Person or entity authentication | Argon2id passwords, TOTP two-step sign-in (required for health care), lockout |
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

- [ ] AWS account created; **BAA accepted in AWS Artifact**
- [ ] Only HIPAA-eligible AWS services used for PHI
- [ ] Root data key from KMS/Secrets Manager (not an environment file); key rotation plan
- [ ] Database encrypted at rest, backups encrypted, restore tested
- [ ] TLS 1.2+ everywhere; `NODE_ENV=production` (Secure cookies)
- [ ] Bedrock enabled for the AI coach under the BAA (or the coach stays on built-in guidance)
- [ ] Email/SMS provider covered by a BAA, and messages carry no PHI
- [ ] Payment processor (Stripe/Square) for POS, so card data never touches our servers (PCI)
- [ ] Log retention ≥ 6 years for audit and security records (activity log: recent months in the database, older months archived encrypted to an S3 bucket with Object Lock, see ARCHITECTURE.md; CloudTrail and CloudWatch exports likewise)
- [ ] Penetration test and vulnerability scanning
- [ ] Written risk analysis (164.308(a)(1)), security policies, incident response and breach notification plan
- [ ] Workforce training; named security and privacy officers
- [ ] BAA template offered to customers who are covered entities (SAS Business acts as their business associate)
- [ ] Legal review by a HIPAA attorney

## Activity log check

- The background jobs recompute every chain of the activity log once a day (`AUDIT_CHECK_HOURS`, default 24; it
  can't be off online): each entry's seal must match its contents and the entry before it, each entry must be in its
  own business's chain, and each chain's remembered last entry must be its real last entry (newest entries removed).
  Archived months are started from where they ended. The check reads one consistent snapshot, in batches, so the
  app keeps working and new entries never look like tampering.
- Each run is kept in `audit_checks` (chain keys and entry numbers only) and recorded as `audit.check`.
- Alert, once per newly broken chain: an error line `ACTIVITY LOG CHECK FAILED` with business ids and entry numbers
  (online, a CloudWatch alarm emails the operator, AWS_SETUP.md step 12), and an email to the business's own mailbox
  that says only that entries were changed or are missing and what to do (no names or health details;
  `security_alert` in `email_log`; `audit.alert` in the activity log). The shared account chain and the original
  single chain are emailed to every business only on the computer install; online the operator's alarm covers them.
- Activity log screen: the last check covering the business (daily, or its own Check now, which checks its chain and
  is audited); the home screen warns people who can see the activity log when the last check found a problem.

## Still to build

- Break-glass emergency access
- Audit export (the scheduled check with alerting is done, see "Activity log check" below)
- Customer data export and deletion (account closing)
- Admin view of team members' sessions with remote sign-out (each person can already see and sign out their own devices)
- Key rotation (re-encryption job)

## Local test install (owner's own computer)

`docs/LOCAL_INSTALL.md` runs SAS Business on the owner's computer for testing in
their own practice. The app's safeguards (encryption, two-step sign-in, automatic
logoff, audit log) are the same. Differences: plain http on the computer and
private Wi-Fi (no TLS), the computer's own security (disk encryption, screen lock),
and backups kept by the owner. Whether HIPAA applies depends on whether the
practice is a covered entity; that is the owner's determination.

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
  one learned from staff); a Tailscale or this-computer-only address is never used.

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
forms for that visit (owner can turn this off). The link's address is the hosted `PUBLIC_URL`, or locally
the Wi-Fi address learned from signed-in staff's successful requests: never from a public page's headers,
so nobody outside the business can make emails point somewhere else. Only one automatic link per client
is live; staff-made links are not touched. The wording stays general ("please fill in your forms").

## Accounting extras

Receipt photos and PDFs are stored as encrypted files (AES-256-GCM, key derived from `DATA_KEY`), recognized
by their content, shown only to roles with finance access, and every view is audited. Mileage trip purposes
("home visit") can point to a client, so they are encrypted like expense vendors and notes.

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

Every role, the owner included, sees only the clients they provide care to (`client_access`, kind
`provider`: they added the client, the client booked with them online, they imported them) and clients who
agreed to share with them. Sharing needs the client's OK: a checkbox on their signed consent form (shown when
the business has more than one provider; the signed answer is kept with the form, and sets sharing with every
provider) or recorded on the client page by one of the client's own providers, who must confirm the client
agreed (chosen people, or everyone). Stopping sharing needs no OK. Every change is audited (ids and counts).
A client someone cannot see answers "not found" everywhere (details, contact, notes, forms, packages, fees,
changes to their visits, checkout); lists leave them out; sales, receipts, packages and email lists keep the
money but show "Another provider's client"; the schedule shows other providers' visits as "Busy" (time and
provider only). Booking a client with a provider who cannot see them is refused until the client agrees.
Online booking matches a returning client only among the chosen provider's clients; otherwise that provider
gets a separate record. Upgrade (027): existing clients stay visible to the owner and to anyone who already
has appointments or notes with them. Staff can now add and edit their own clients (`phi:write`).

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

## Payroll

- Owner only (`payroll:manage`). Names, Social Security numbers (and contractor EINs, and a sole owner's own Social Security number used as the business tax ID), email, home address, the federal W-4 and the state withholding form (`state_w4_enc`) are FieldCrypto. SSNs are never sent back in full, only masked to the last 4 digits.
- Every view and change of a person or pay run is audited with ids only; no names, numbers or amounts in audit metadata.
- Payroll holds no client health information; pay runs read only counts and totals from checkouts (services, sales, tips) for the linked team member.
- Tax table approvals (`payroll_tax_approvals`) hold only the set id, revision, approver's user id and role, and time. The accountant (bookkeeper role, `payroll:taxes`) sees the tax tables and which states the business has employees in, never the people, their pay or their numbers.
- The update check (computer installs, `UPDATE_CHECK_URL`) only downloads the website's public `app-latest.json`; no business, user or payroll data is sent.
