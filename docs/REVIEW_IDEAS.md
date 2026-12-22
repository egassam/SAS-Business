# Ideas from other apps' reviews (2026-12-20)

Owner, 2026-12-20: "Can you go out and read the reviews of every aspect of this app? For example reviews for scheduler, POS, accounting, etc... Then compose a list that could improve our app depending on what you find."

What was read: public reviews and review summaries on Capterra, G2, Trustpilot, Software Advice and GetApp for Vagaro, MassageBook, Mindbody, Square (Point of Sale and Appointments), Fresha, Booksy, Booker, Jane, ClinicSense, QuickBooks Online, Wave, FreshBooks, Xero, Gusto, PushPress, Wodify, Glofox and chiropractic billing apps (ChiroTouch, ChiroSpring, PayDC, Herfert). Some sources are competitors' blogs, so treat those as one side's view. Reddit threads didn't come up directly.

Each idea was checked against the app's code on 2026-12-20, so things No SAS Business already does are left out (listed at the end). Nothing here is built yet; ask the owner's build questions before starting any of them.

## Scheduling and online booking
1. **"Next available" on online booking.** (Built 2026-12-20: Soonest openings and "Who would you like?".) Booker reviewers called the lack of it their clients' "number one complaint": clients want the soonest opening with a chosen person, not to tap through day by day. Not in the app.
2. **Clients never left wondering if they booked.** (Built 2026-12-20: a "You're booked!" screen with Add to calendar, a calendar file in the confirmation and reminder emails, Directions, the forms link and Book another visit. The text confirmation waits for the toll-free number.) A Vagaro owner lost $700 in one day when clients didn't get a confirmation and cancelled. The app emails one; add a clear "You're booked" screen with Add to calendar, and a text confirmation once the toll-free number is approved.
3. **Reply to a reminder text to confirm or cancel** (two-way texting). Reviewers value confirming by text. Needs the toll-free number first.
4. **Text the waiting list when a time opens.** The waiting list exists; reviewers and vendors point to a text blast for last-minute openings. Needs the toll-free number.
5. **Don't flood clients with messages.** (Built 2026-12-22: a weekly limit on marketing emails, and one reminder for two visits the same day.) Fresha businesses heard complaints about too many notifications. One setting for how many messages a client gets, and combine messages sent close together.

## Point of sale and payments
6. **Never lose a sale in progress.** (Built 2026-12-20: Sales in progress, saved on the server as it's filled in.) Square reviewers lost sales when the app glitched mid-sale. Save the checkout as it's filled in, so a refresh or dropped signal brings it back.
7. **Every fee shown plainly, in one place, with no paid add-ons for basics.** (Built 2026-12-22.) The most common complaint across Vagaro, Mindbody, Fresha, Booksy and MassageBook is being "nickeled and dimed": text credits, marketplace fees on clients the business found itself, forms as an add-on. A plain fees page that matches what's charged would set No SAS Business apart.
8. **A plan for when card payments are down.** (Built 2026-12-20: Card, charge later, with a reason, a Cards to charge list, pay links and morning emails.) Square reviewers were stuck during outages. Let staff record a sale as "card to charge later" and finish it once payments are back.

## Intake forms and SOAP notes
9. **Body map on SOAP notes** (tap or draw where it hurts and what was worked on). (Built 2026-12-20.) ClinicSense reviewers call it one of its best features; others wish their app had it. (Corrected 2026-12-20: the app already has a tap-the-areas-treated diagram, `BodyDiagram.tsx`; what it lacks is marks for what was found, notes per area and drawing.)
10. **Faster notes: start from the last visit's note.** (Built 2026-12-20: Start from last visit on a new note.) Jane's most common complaint is too many clicks to chart. Not in the app.
11. **SOAP notes that work fully on a phone.** (Built 2026-12-20: saved as you type, one part at a time on a phone, quick phrases, a voice typing tip, Notes to finish with Write note, and an evening email with the count.) ClinicSense reviewers complained they had to wait until they got home to write notes. Check every note template on a phone.

## Insurance billing (paper claims built 2026-12-22)
12. **Built 2026-12-22.** Catch mistakes (codes, modifiers, missing details) before a claim is sent, send secondary insurance automatically after the primary pays, and keep a list of denied claims to follow up. Those are the praise and complaints that come up most in chiropractic billing reviews.

## Memberships and group classes
13. **Move a person from one class to another** without cancelling and rebooking. (Built 2026-12-22: Move on the class's page.) A fitness studio on Vagaro said it couldn't. Not found in the app.

## Marketing
14. **Ask for a review automatically after a visit** (email now, text later). (Built by email 2026-12-20; texting waits for its own opt-in and the toll-free number.) The app has a "Leave us a review" button on the business page, but doesn't ask. MassageBook reviewers credit automatic review requests with building their Google listing.
15. **Scheduled campaigns go out on time, with a sent report.** (Built 2026-12-22.) Vagaro reviewers said planned emails went out late, texts days late, and some customers were missed. Show who each campaign went to and when.

## Accounting
16. **Recognize transfers between the business's own accounts by themselves.** (Built 2026-12-22.) QuickBooks reviewers say transfers often get mislabeled and need fixing at reconciliation.
17. **Show why a bank line was matched or sorted** (Built 2026-12-22.), with one tap to undo. Reviewers found QuickBooks' sorting errors slow to find.
18. **Walk people through reconciling step by step.** (Built 2026-12-22.) Even QuickBooks users who like the bank feed call reconciling "not straightforward".

## Payroll and HR
19. **Time clock for hourly staff** (Built 2026-12-22.) (clock in and out, breaks paid or unpaid) that feeds payroll. Gusto leaves it out of its cheapest plan, and a reviewer couldn't track a paid lunch break. Not in the app.

## Everywhere
20. **Fast help.** (Built 2026-12-22.) Slow or inconsistent support is the top complaint about Mindbody, Gusto and QuickBooks. The AI coach helps; add a "Report a problem" button that sends the screen's name and what went wrong straight to the No SAS Business admin.
21. **Say when something is down.** (Built 2026-12-22.) Reviewers of Square and Mindbody were left guessing during outages. A short notice in the app when a service (email, texts, card payments) isn't working.
22. **Help businesses tell their clients they've switched.** (Built 2026-12-22.) Switching guides say clients who booked on the old app need to be told. A ready-made "We've moved our booking" email for the business's client list, offered at the end of import.

## Already in No SAS Business (left out above)
Confirmation emails; changing or cancelling from the email link; a waiting list; memberships that retry failed cards after 1, 3 and 7 days with emails and a way for members to update their card; deposits and no-show fees; intake forms that go out of date after 12 months; a call button for the client on the schedule; one-button import from other apps; clear review link on the business page; two-step sign-in with remember this device.
