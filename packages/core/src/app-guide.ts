/**
 * The coach's guide to No SAS Business: where each thing is and how to do it, and what to try when
 * something goes wrong (owner, 2026-12-10: "make sure it is fully capable of helping people with as many
 * problems as possible in the app"). The AI coach gets all of it; the built-in coach (no AI connected)
 * answers from the best-matching sections. Keep it in step with the screens when they change.
 *
 * Menus: the bottom bar (phone) or side menu (computer) has Home, Schedule, Clients, Sales and More.
 * Most settings are under More. Which items someone sees depends on their role.
 */
export interface GuideSection {
  id: string;
  title: string;
  /** Screen addresses this section is about, so the coach knows where the person is. */
  paths: string[];
  /** Words people use when asking about it. */
  keywords: string[];
  text: string;
}

export const APP_GUIDE: GuideSection[] = [
  {
    id: "getting-around",
    title: "Getting around",
    paths: ["/", "/more"],
    keywords: ["menu", "find", "where", "home", "navigate", "more", "settings", "screen", "lost"],
    text: `The menu (bottom bar on a phone, side menu on a computer) has Home, Schedule, Clients, Sales and More. Home shows today and shortcuts. More lists everything else in groups, in ABC order, with a Search the menu box at the top: Booking and schedule (Calendar sync, Email and reminders, Online booking, Rooms, Services, Waitlist, Working hours and time off); Clients (Bring clients back, Customer retention); Gyms and studios (Check in members, Group classes, Levels or belts, Memberships, Workouts); Health care (Emergency access, Insurance billing, Intake forms, Statements for insurance); Lash, brow and waxing (Beauty form and patch tests); Marketing; Money and reports (Accounting and reports, Payroll where it's on); Selling (Credit card surcharge, Estimates, Gift certificates, Invoices, Packages report, Payments packages and products, Sell gift certificates online); Team and HR (HR, Team); Tutoring and lessons (Lessons); You (Account and security, Install on your phone, Light or dark); Your business (Activity log, Branding, HIPAA, Import, Modules, Your data, Your plan). If something is missing, your role may not include it (ask the owner), or its tool is turned off (More, Modules: turning a tool off hides its items from More). Someone in two or more businesses taps the business name at the top to switch.`,
  },
  {
    id: "schedule",
    title: "Schedule and appointments",
    paths: ["/schedule", "/schedule/new"],
    keywords: ["schedule", "appointment", "book", "calendar", "visit", "repeat", "recurring", "reschedule", "move", "cancel", "no-show", "double", "week", "day view"],
    text: `Schedule shows the day, week or month; swipe or use the date bar to move between days. To book: Schedule, New appointment, choose who it's with, the client (or add a new client with name, phone and email), the service, date and start time, then Repeat if it happens again (weekly or other, ending after a number of visits, on a date, or never). The app refuses double bookings and times outside working hours; for a repeating visit it can skip just the clashing dates. Tap a visit to move it (new date and time), cancel it (late or not), mark a no-show, or Check out. A late cancel or no-show can add the fee set under More, Payments packages and products, Cancellation policy and fees. Other providers' visits show as "Busy" (with who and the room). Visits at the same time sit side by side. On the Day view, All together, By room or By person shows a column for each room (plus No room for services that don't use one) or each provider; the choice is remembered on that phone or computer.`,
  },
  {
    id: "hours",
    title: "Working hours, time off and rooms",
    paths: ["/availability", "/rooms"],
    keywords: ["hours", "working hours", "time off", "vacation", "holiday", "closed", "room", "rooms", "available", "availability", "open times"],
    text: `More, Working hours and time off: set each person's weekly hours, and add time off with a first and last day (and a note). Online booking only offers times inside working hours and outside time off. More, Rooms: add your treatment rooms and choose which services use a room; two visits never share a room at once. If online booking shows no times, check working hours, time off, busy times from a synced calendar, rooms, and Online booking's minimum notice and days ahead.`,
  },
  {
    id: "hand-texts",
    title: "Text reminders by hand",
    paths: ["/schedule/text-reminders"],
    keywords: ["by hand", "tomorrow", "my own phone", "tap to send", "text it myself", "text myself"],
    text: `Schedule, Text reminders (also under More) lists tomorrow's clients with a phone number; the buttons change the day. Tap Text it and your phone's texting app opens with the reminder written: tap Send there. If the message comes up empty, tap Copy message and paste it. The app marks it Texted; if you didn't send it, tap Not sent. It's free and needs no approval, and replies come to your own phone. A client who hasn't said yes to texts is marked: ask first, then tap They said yes. Someone who replied STOP has no Text button. Providers see their own visits; the owner and front desk see everyone's, except that another provider's private clients show only to that provider and the front desk. Texts that go out by themselves are the texting add-on (More, Texting).`,
  },
  {
    id: "waitlist",
    title: "Waitlist (filling cancellations)",
    paths: ["/schedule/waitlist"],
    keywords: ["waitlist", "wait list", "waiting list", "cancellation", "fill cancellations", "opening", "opened up", "first to book"],
    text: `More, Waitlist. The owner turns it on and chooses how late an opening is still offered (for example up to 2 hours before). It uses the online booking page: clients tap Join the waitlist when no time works, and choose the days, mornings, afternoons or evenings, and who with (or anyone). Staff can also add one of their clients (Add a client to the waitlist). When a visit is cancelled or moved, by staff or by the client from their email link, everyone waiting who fits is emailed at once with a link; the first to book gets it, and the others are told it's taken and stay on the list. The booking has the usual checks and the cancellation policy, and an unpaid no-show or late-cancel charge stops it as on the booking page. Emails say only the business, the date and the time. Texts aren't sent yet (they need a texting provider with a BAA). Someone who books or taps Leave the waitlist comes off the list; Remove takes someone off by hand.`,
  },
  {
    id: "memberships",
    title: "Memberships (gyms and studios)",
    paths: ["/memberships", "/memberships/plans", "/memberships/settings", "/memberships/new", "/memberships/:id", "/memberships/:id/cards", "/memberships/join-link"],
    keywords: ["membership", "memberships", "member", "members", "gym", "dues", "monthly plan", "yearly plan", "family plan", "household", "freeze", "waiver", "sign-up fee", "contract", "past due", "member discount", "join", "join page", "autopay", "automatic payments", "card on file", "member page", "renewal"],
    text: `More, Memberships. The owner makes each plan (Plans): unlimited visits or a set number a month, billed monthly or yearly. Extras are off until the owner turns them on: a sign-up fee, a minimum term with an early-cancel fee, a member discount (percent off services and products, taken off automatically at checkout while the membership is active), sales tax, and who it covers (one person, extra household members at a set price each, or a family plan at one price for up to a number of people). Sign up a member: choose who pays, the plan, anyone else on it and the start date; the member reads the plan's terms and the membership agreement and waiver, ticks that they agree and types their name to sign. The waiver is a generic one to use as is, change or replace (Settings and waiver; have a lawyer look it over); members keep the version they signed. Each month's (or year's) payment is due on the same date and shows on the membership, the client page and checkout (Take payment), where it's paid like any sale. Automatic payments (needs your Stripe account connected): on the membership, Show QR code and send link gives the member their own page (scan at the desk, or Email the link); there they save a card, paying what's due now, and later dues are charged to it automatically, with the credit card surcharge if you charge one. A refused card is tried again after 1, 3 and 7 days, and the member is emailed a link to update it. Members also get a welcome email with their link, a receipt for each charge, and a reminder 30 days before a yearly renewal. Stop automatic payments goes back to paying at the desk. The Join page: tick Offer on the Join page on a plan, then Memberships, Join page and QR sign gives the link and a sign to print; it's also on your business page, your booking page, and a Memberships post in the design studio. People pick a plan, type each person's name, agree and sign (for anyone under 18, as their parent or guardian) and pay the sign-up fee and first period by card. On their member page, members see their check-in codes and payments, can ask to freeze (staff approve or decline under Asked to freeze, and the member is emailed the answer), and can cancel if you allow it (Settings). A payment not made on its day makes the member Past due; after the number of days the owner chooses, check-in says access has stopped until it's paid. Staff can waive a charge, add or remove household members, freeze (no billing or check-in; optional unfreeze date) and cancel (today or at the end of the time paid for; before a minimum term ends, the early-cancel fee is added unless waived). Member cards: each person gets their own QR code to print or show on a phone. Prices you change later don't change what current members pay.`,
  },
  {
    id: "check-in",
    title: "Checking members in",
    paths: ["/check-in"],
    keywords: ["check in", "check-in", "checkin", "scan", "qr code", "member card", "front desk", "door", "visits this month", "open the door", "unlock", "kisi", "smart lock", "door hours"],
    text: `More, Check in members (or Check in members on Memberships). Scan the member's QR code with a barcode scanner (it types the code in) or the phone's camera (Scan with the camera, on phones that support it), type the code, or search their name. It shows the member's plan, whether they can come in (Active or Past due within the owner's days) and their visits this month, and counts the visit. Frozen, ended, too late on a payment, or out of visits this month: it says why and doesn't count it; Let them in anyway counts it and records that staff chose to. Open the door (a Kisi smart lock): once checked in, staff tap Open the door. The owner sets it up under Memberships, Settings, Door: paste the Kisi API key, choose the door, stand at the door and tap "I'm at the door: use my location", choose how close members must be and the door hours (or 24/7), then tick Members can open the door from their page and Save; Try the door opens it to test. Members then see Open the door on their own page: it works only for members in good standing, within the door hours, with their phone at the door (its location is checked each time and never saved), and counts as that day's check-in.`,
  },
  {
    id: "workouts",
    title: "Workouts (machine QR codes, programs, progress and check-ins)",
    paths: ["/workouts", "/workouts/signs", "/workouts/exercises/:id", "/workouts/people/:id", "/workouts/programs", "/workouts/programs/:id"],
    keywords: ["workout", "workouts", "exercise", "exercises", "machine", "broken", "out of order", "sets", "reps", "weight", "trainer", "this hurts", "sore", "swap", "qr sign", "fitness", "program", "personal best", "goal", "body weight", "measurements", "progress photo", "under 18", "weekly check-in", "slipping away", "video", "form check", "clip", "answer videos"],
    text: `More, Workouts. Turn it on (owner, admin or manager), then Add the app's exercise list or Add an exercise: its name, equipment, what's written down for a set (weight and reps, reps, seconds, or minutes and distance), how to use it, the parts of the body it loads, a photo, a video link (your own on YouTube or anywhere with an https address; it opens in a new tab) and the swaps you approve. Print QR signs gives a sign for each machine. Anyone who scans one sees how to use it and can report it broken, with no sign-in. Members with an active membership, and any client who has a trainer, sign their phone in once with a code sent to the email on their client page (or tap Open workouts in the client portal, which signs out with the portal); then they see what they did last time and log sets. With no signal, sets are kept on the phone and sent when it's back. When a membership ends they can look but not add. This hurts: they choose where it hurts, are told to stop, and see the swaps you approved that don't load that spot; their trainer and the owner are told on Home and Workouts (with no trainer, the owner, admins and managers are). A trainer is chosen on the client's page, under Trainers: the owner, admins and managers choose anyone, and a provider can add themselves. Only a person's trainers and the owner see their workouts. Broken machines show to the whole team: tap Mark fixed when it works again. Open programs: make a weekly program, add the ready-made ones, or have the AI write a draft from your own exercises (it gets no client details; check it before saving). Give one on a person's Workouts page, or offer it for members to choose. On that page you can also log a session, and see their goals, personal bests and measurements. Progress photos are private: the member adds them on their own phone and chooses which trainer, or the owner, sees them. Mark someone under 18 on the client's page, under Trainers: measurements and photos are then off, and any there were are deleted. Members with a trainer get a Weekly check-in on their phone, which shows under New check-ins. Who's slipping away lists people who stopped coming, cancelled a lot, or stopped logging or checking in, with a message to email (once a day at most), text or call. Your own video, on an exercise's page, adds a clip of up to 1 minute that anyone at the machine can play. Form checks: a member 18 or older films a set for one trainer they choose, who writes back once; only the two of them see it, and the video is deleted after 90 days. On the Schedule, once workouts are on: a Workouts link, a box when videos wait for your answer, and a Workouts button when you open the visit of someone you train. To set aside time each week to answer videos, open More, Working hours and time off, then Time to answer videos: it shows on the schedule and can't be booked online. Notes between trainer and therapist, on the client's page, works once the client agrees, on their phone or in person. After someone leaves, their workouts stay for a year for them to look at and download, then they're deleted.`,
  },
  {
    id: "classes",
    title: "Group classes",
    paths: ["/classes", "/classes/setup", "/classes/:classId/:date"],
    keywords: ["class", "classes", "group class", "spin", "yoga", "boot camp", "roster", "instructor", "substitute", "class waitlist", "drop-in", "drop in", "no-show", "late cancel", "class schedule", "class pack", "class packs", "punch card", "class reminder", "reminder email"],
    text: `More, Group classes (or Group classes on Memberships). The owner adds each class under Classes and rules: name, instructor (from the team), room, the days it repeats every week, start time, length, most people, drop-in price, and a first and optional last date. An instructor or room can't be double-booked with appointments or other classes, and online booking never offers an instructor's class times. Each plan says whether classes are included (Plans, Group classes: not included, included, or each class uses one of the month's visits). Booking rules (owner): how many days ahead members can book, the most classes a member can have booked at once, how many hours before class members can no longer cancel themselves, and what a late cancel or no-show costs a member (nothing, a fee added to the membership, or a visit used up). Members book and cancel from their own member page; when a class is full they join its waitlist, and when a spot opens the first person waiting gets it and is emailed. Tick Public class page for drop-ins so non-members can book online (paying the drop-in price by card if Stripe is connected, otherwise at the desk) and cancel from the link in their email (card payments refunded). Tap a class on the week's schedule for its roster: Check in, No-show (after it starts), Cancel, Late cancel, Undo, Add someone (a member, or anyone as a drop-in who pays at the desk), and Mark everyone not checked in as a no-show. The owner can change one date only (a substitute instructor, another room or time) or cancel that date: everyone booked is emailed, visits are given back and card payments refunded. Reminder email before class (Booking rules, owner): how many hours before class everyone booked (members, drop-ins and class pack holders) gets a reminder with a link to cancel (default 24; No reminders turns them off); the waitlist and people who booked inside those hours don't get one. Class packs (owner, Classes and rules): a name, number of classes, price, and how many days it lasts from purchase (or never expires), sold at the desk and, if Stripe is connected and Sell online is ticked, on the public class page. A pack is for one person. Group classes, Class packs: sell one at the desk (the client is emailed a private link), see open packs and classes left, Email the link again, and (owner or admin) Refund unused classes at their share of the price (back to the card if bought online; upcoming classes from the pack are cancelled and the pack closes). From the pack's link the person books any class without a card and cancels before the cutoff (the class goes back to the pack). Staff adding someone to a class use their pack if they have one. A late cancel or no-show uses a class; staff can choose Late cancel, give the class back, or No-show, give the class back. Emails go when 1 class is left and 7 days before a pack expires. In the books, a pack is owed to the client until each class's date comes; classes not used by the expiry date are kept as income; the What you owe clients report shows class packs. Class emails leave out the class name (and the pack's name) where HIPAA applies.`,
  },
  {
    id: "member-reports",
    title: "Member reports",
    paths: ["/member-reports"],
    keywords: ["member report", "member reports", "busy hours", "busiest", "attendance", "fill rate", "at risk", "haven't come in", "churn", "members lost", "dues report", "failed payments", "class report", "spreadsheet", "csv"],
    text: `Memberships, Member reports (also on Group classes). For the owner, admins and managers. Members and dues: memberships now (active, past due, frozen) and what's owed, and for each of the last 12 months the members gained and lost, members at the month's end, dues collected and failed card payments. Busy hours: check-ins by hour and day over the last 30, 90, 180 or 365 days (darker is busier; class check-ins count at the class's start). Classes: by class and by instructor, classes held, how many came, the average, the fill rate, no-shows, late cancels and people still on the waitlist when class started. Members to check on: members who can come in but haven't for 7 to 90 days (the owner can make a choice the usual), longest away first, with a link to each client. Each report has Download spreadsheet (CSV); downloads are recorded in the activity log.`,
  },
  {
    id: "software",
    title: "Software subscriptions (software companies)",
    paths: ["/software"],
    keywords: ["software", "saas", "subscriber", "subscribers", "mrr", "recurring revenue", "recurring income", "arr", "churn rate", "trial", "free trial", "stripe subscriptions", "nexus", "sales by state", "economic nexus", "software company"],
    text: `More, Software subscriptions (on when the business type is Software company, or turned on under Modules). For the owner and the bookkeeper. The owner connects the Stripe account the subscriptions are billed through (Publishable and Secret key, or a restricted key with Read access to customers, subscriptions, invoices, products and balance); the first time, all of Stripe's history is read in, then it's read again every 6 hours, or tap Read Stripe now. Look only: refunds, cancellations and plan changes are made in Stripe. Your numbers: recurring income a month and a year, paying subscribers, free trials, failed cards, and each of the last 12 months (recurring income, paying, trials started, new paying, cancelled, churn). Customer accounts: each customer's plan, price, status, what they've paid, last payment and failed payments, with a search. Sales by state: sales to each state this year and in the last 12 months against the state's threshold for sellers from elsewhere, with a warning at 80%; your own state is marked. The books are kept automatically: paid subscriptions are income in Profit and loss (before the sales tax Stripe collected; on accrual a yearly plan is spread over its 12 months and the rest shows as paid ahead), Stripe refunds come off, and Stripe's fees are under Bank and card fees. Each list has Download spreadsheet (CSV).`,
  },
  {
    id: "hipaa-setting",
    title: "Does HIPAA apply? (owner)",
    paths: ["/hipaa"],
    keywords: ["hipaa", "covered entity", "privacy setting", "does hipaa apply", "not medical"],
    text: `More, HIPAA (owner only): Yes or No. It starts at Yes for medical, massage and wellness businesses and No for salons, restaurants, shops and the rest. With No, everyone on the team who takes bookings sees every waitlist entry (name, email and phone); with Yes, a waitlist entry from the booking page is seen only by the provider it asked for (everyone, if it asked for anyone) and the front desk, and one staff added follows the client privacy rules. Everything else stays the same either way: client details are encrypted, each look is in the activity log, each provider sees only their own clients, and emails never include health details. If you're not sure, ask your accountant or lawyer and keep it on Yes.`,
  },
  {
    id: "hipaa-agreement",
    title: "The HIPAA agreement with No SAS Business (owner)",
    paths: ["/hipaa-agreement"],
    keywords: ["hipaa agreement", "baa", "business associate agreement", "business associate", "sign agreement", "can't add clients", "clients can't be added"],
    text: `More, HIPAA agreement. Where HIPAA applies, the owner signs a Business Associate Agreement with No SAS Business before the first client is added: read it, enter the business's legal name and your title, check the box, type your full name (that's your signature) and tap Sign the agreement. Until then clients can't be added or imported, and online booking and class pages aren't open. A business that already has clients is asked the next time its owner opens the app; the rest of the team keeps working. Only an owner can sign. A copy is emailed, and the signed one is always in More, HIPAA agreement, to read or print. If HIPAA doesn't apply to your business, choose No under More, HIPAA and there's nothing to sign.`,
  },
  {
    id: "openings",
    title: "Last-minute openings (post or email)",
    paths: ["/openings"],
    keywords: ["openings", "last minute", "last-minute", "open times", "post openings", "fill the schedule", "slow day"],
    text: `Marketing, Last-minute openings (or Post openings on the Schedule's day view for today or tomorrow) shows the open times on your booking page for today or tomorrow, by service. Make a social post opens the design studio with a ready post (times, services, Book now and a QR code to your booking page) to look over and download. Email your clients makes an email campaign draft with the same times and a Book now button, sent to clients who get marketing emails once you press send. Provider names are left off. Needs online booking turned on.`,
  },
  {
    id: "calendar-sync",
    title: "Calendar sync (Google, Apple, Outlook)",
    paths: ["/calendar-sync"],
    keywords: ["sync", "calendar sync", "google calendar", "apple calendar", "icloud", "outlook", "iphone calendar", "subscribe", "ical", "ics", "webcal", "busy", "personal calendar", "block times"],
    text: `More, Calendar sync works both ways. Out: Get my calendar address, then tap Apple Calendar, Google Calendar or Outlook to subscribe; appointments show up and stay up to date (Apple checks within the hour; Google can take several hours). Events say only "Appointment" (the whole-business calendar adds the provider's first name), because client names are health information; only the owner can choose client initials or names, after confirming a BAA covers that calendar (free Google, iCloud and Outlook.com calendars have none). Providers sync their own appointments; the owner and front desk can also sync everyone's. The address is shown once; Make a new address stops the old one, and Stop syncing turns it off. In: paste your own calendar's secret address (Google: Settings, your calendar, Secret address in iCal format; iCloud: share as Public Calendar; Outlook: publish the calendar and copy the ICS link). It's read every 15 minutes; its events block those times from online booking, and staff booking over one get a warning and can book anyway. Only you see your events' names; others see Busy. All-day and "free" events don't block anything; use Time off for days away. Syncing a calendar in two directions at once (editing appointments from Google) isn't available.`,
  },
  {
    id: "clients",
    title: "Clients",
    paths: ["/clients", "/clients/:clientId"],
    keywords: ["client", "clients", "customer", "patient", "add client", "contact", "phone", "email", "merge", "duplicate", "search", "share", "sharing"],
    text: `Clients: search by name, or Add a client (name, phone and email optional). A client's page shows visits, packages, fees owed, invoices, intake forms, SOAP notes and contact choices. Each provider sees their own clients and those shared with them; a client can be shared with other providers with the client's OK. Two records for one person: on the client's page, Merge another record into this one. Covering for a colleague when care can't wait uses More, Emergency access (it asks for a reason and your password, lasts up to 4 hours, and owners are told).`,
  },
  {
    id: "notes-forms",
    title: "SOAP notes and intake forms",
    paths: ["/notes/:noteId", "/intake-settings", "/intake-forms/:formId"],
    keywords: ["soap", "note", "notes", "chart", "sign", "addendum", "intake", "form", "forms", "health history", "consent", "waiver", "signature", "draw", "questions", "custom", "chiropractic", "physical therapy", "acupuncture", "template"],
    text: `SOAP notes are on the client's page: write, then sign. A signed note can't be changed; add an addendum instead. The note follows the specialty of the person who starts it: chiropractors get segments adjusted, adjusting techniques, range of motion, tests and home care; physical therapists get range of motion, strength, special tests, treatment given, home exercise program and goals; acupuncturists get tongue, pulse, pattern, points used, methods and needle retention; massage therapists (and everyone else) get the massage note with areas, pressure and techniques. The specialty is set on the Team page. When a client has filled in a new health history since their last note, the next note starts with it: the pain, tension or numbness spots they tapped are on the body map, and what brings them in and where it hurts are in Subjective, marked as from the client's form. Check it with them, change anything, then add your own part before signing. Start from last visit keeps the new spots and adds last visit's. Intake forms (health history and consent): set your consent wording, how long links work, and your own questions under More, Intake forms. Your own questions go at the end of the health history: yes or no, short answer, long answer, pick one or pick several, each required or optional; signed forms keep the wording the client saw. Clients sign by typing their name or drawing their signature (their choice; the name is typed either way). On the client's page, send a forms link by email, copy the link to text it, or fill it in on this device. Confirmation emails can include the forms link automatically when forms are due.`,
  },
  {
    id: "lessons",
    title: "Tutoring and music lessons: parents, students, attendance, lesson notes and make-ups",
    paths: ["/lessons", "/lessons/students/:clientId", "/lessons/:appointmentId/:date"],
    keywords: ["lesson", "lessons", "tutor", "tutoring", "music", "piano", "teacher", "student", "parent", "child", "homework", "practice", "attendance", "missed lesson", "make-up", "makeup lesson", "late"],
    text: `For tutors and music, language and art teachers. Turn it on in More, Modules (Tutoring and lessons, Lessons), and mark services as lessons in More, Services (names that sound like lessons are marked already). Each student has their own client page; on it, add their parent, who may already be on your list or be someone new. The parent is the contact: they book, pay and get the emails, and their phone and email are used for the student. An adult student needs no parent. Booking a visit, or online, there's a box for the student's name. On the day, open the lesson on the Schedule and mark it Came, Late or Missed. For a missed lesson you choose each time: charge it, don't charge, or owe a make-up lesson. When you book the make-up, open it on the schedule and choose This is a make-up lesson. The lesson note has What we covered, Homework or practice (both show the parent in the client portal) and a Private note that never does. More, Lessons lists your students, and on the Home screen's list of notes to finish, lessons not marked yet show as Mark lesson. Only the student's own teachers and the owner see lesson notes; the front desk sees the schedule and attendance.`,
  },
  {
    id: "levels",
    title: "Levels or belts for a studio's students",
    paths: ["/levels"],
    keywords: ["level", "levels", "belt", "belts", "martial arts", "karate", "dance", "grade", "rank", "promote"],
    text: `For yoga, dance and martial arts studios (or any business that turns on Levels or belts in More, Modules). In More, Levels or belts, start from a ready list or add your own names in order. On a student's client page, set their level with the date they reached it; earlier levels stay as their history, and they see their level in the client portal.`,
  },
  {
    id: "beauty",
    title: "Lash, brow, waxing and tanning: the beauty form, consent and patch tests",
    paths: ["/beauty"],
    keywords: ["lash", "lashes", "brow", "brows", "wax", "waxing", "sugaring", "tint", "spray tan", "beauty form", "patch test", "allergy", "allergies", "beauty consent"],
    text: `Turn it on in More, Modules (Lash, brow and waxing). In More, Services, mark each one This is a lash, brow, waxing or tanning service, and tick It needs a patch test first where it does (names that fit are ticked already; waxing usually isn't). Clients with those visits are asked for the beauty form once a year: allergies, skin and health, medicines and products that affect skin, reactions, their last patch test, and a consent they sign. It's sent and signed like the other intake forms, from the client's page. What to check shows on their page. The patch test warning shows on the visit and the client's page when it's missing, out of date or they reacted; it never stops a booking. Add a patch test you did on the client's page, Patch test, Add a patch test. More, Beauty form and patch tests: the owner sets how many months a patch test counts (6 to begin with) and the consent wording. The front desk sees that a patch test is needed, not the form or that someone reacted.`,
  },
  {
    id: "addresses",
    title: "Job addresses: where the work is done",
    paths: [],
    keywords: ["job address", "job addresses", "client address", "property", "rental", "directions", "gate code", "access notes", "where is the job", "travel to clients", "map", "where it happens", "phone or video", "phone call", "at my place", "studio"],
    text: `For businesses that go to their clients. On from the start for home and professional services; any other business turns it on in More, Modules (Job addresses). On a client's page, Job addresses, Add an address: give it a name (Home, Rental, Office), the address, and private access notes (gate code, parking, a dog). A client can have several; the main one fills in when booking, or choose another or type a new one. The visit shows the address with Directions, which opens the phone's map app, and Change address. The access notes show only to the owner and the staff on that job, and are never emailed. The address is in the client's booking, change and reminder emails (not cancellations), and can print on invoices. Online booking asks for the address of the job; clients signed in to the portal pick one of theirs or type a new one. Changing the address on a visit doesn't email the client. Each service says where it happens: More, Services, Change price, place, who does it or forms, Where it happens: At the client's address (how every service starts), At your place, or By phone or video. Only a service at the client's address asks for an address, online and in the app; for the others the client's emails give your business page's address or say by phone or video. An address can still be added on the visit. Changing a service leaves visits already booked as they are.`,
  },
  {
    id: "estimates",
    title: "Estimates: a price the client approves online",
    paths: ["/estimates", "/estimates/new", "/estimates/:estimateId"],
    keywords: ["estimate", "estimates", "quote", "bid", "approve", "decline", "optional extras", "deposit", "expire", "proposal", "book the job"],
    text: `More, Estimates. On from the start for home and professional services; any other business turns it on in More, Modules. New estimate: choose the client, where the work is done, the last day it's good, and the lines (a service or anything typed, with quantity and price). Mark a line as an optional extra and the client can check it to add it; the total changes. A deposit is optional on each: none, a percent of the total, or a dollar amount. Save draft, then Send: by email (a private link and a PDF) or Get a link to text them; it gets its number (EST-0001) then. The client reads it with no sign-in, types their name and taps Approve or Decline. If there's a deposit and Stripe is connected, they pay it by card right after approving (no card fee is added). Told you in person or on the phone? Tap They said yes. The owner gets an email and a note on Home under Estimates answered. Then open it and tap Book the job (client, service and address filled in) or Make the invoice (a draft with the lines and extras they approved). The deposit sits on their account credit and comes off that invoice when you send it. Paid another way: They paid another way records it. Give the deposit back refunds the card, until it's on an invoice. Before the client answers you can Change it (their link shows the change; send it again to tell them); after, use Copy as a new estimate. Past its last day the client can't approve; give it a later day and send it again. Estimate settings, at the bottom of the list, set how long new ones are good for (30 days at first) and the one friendly reminder email if there's no answer (after 3 days at first, or off). Close it ends one that isn't going ahead.`,
  },
  {
    id: "training-forms",
    title: "Personal training forms: the client's intake and the trainer's visit form",
    paths: ["/training-visits/:visitId"],
    keywords: ["personal training", "trainer", "training form", "visit form", "intake", "par-q", "screening", "goals", "injuries", "exercises done", "homework", "next time", "effort", "energy"],
    text: `Visits for a personal training service use their own forms instead of the health history, massage consent and SOAP note. Mark a service once: More, Services, Change price, who does it or forms, This is personal training, Save. Services with a personal training name were marked already. The client's personal training form asks for emergency contact, date of birth, goals and experience, a health screening (heart, chest pain, dizziness, joints, medicines, a doctor's limits), injuries on a body map and a signature. It's sent, linked in emails and signed like the other intake forms, and asked again after 12 months. With it, once, they sign the Personal training consent, in wording written for training (change it under More, Intake forms), which also has the privacy notice box when that's on. Someone who also comes for massage fills in and signs both. A yes on the screening shows as Check before training; it never blocks the visit. After the visit, the trainer opens it on the Schedule and taps Fill in visit form (it's also under Notes to finish on Home, and New visit form on the client's page works with no visit). It starts with their program or last visit's exercises and last time's numbers: change what's different and mark each set Done, or All done. Then energy, effort 1 to 10, form, any pain and where, the plan for next time, homework, optional weight and measurements (18 or older only) and notes. It saves as you type. Finish and lock: sets not marked done are left out, the exercises go into the client's Workouts, and the form can only be added to after that. The client sees the exercises, the plan for next time and homework in the client portal and in Workouts; never the ratings, pain, measurements or notes on the form.`,
  },
  {
    id: "online-booking",
    title: "Online booking and the client portal",
    paths: ["/online-booking", "/book/:slug", "/portal/:slug"],
    keywords: ["online booking", "booking page", "book online", "link", "qr", "portal", "self booking", "invite", "invitation", "testing", "minimum notice", "days ahead", "buffer", "deposit", "morning", "afternoon", "evening", "statement", "superbill", "insurance", "reimbursement", "npi", "ein", "tax id", "license"],
    text: `More, Online booking: turn it on, choose the booking page name (your link is /book/<name>), which services can be booked, how many days ahead, minimum notice in hours and minutes between appointments; it shows a QR code for the page. Open times are listed under Morning, Afternoon (12 to 5) and Evening. Deposits (same screen, needs Stripe connected): per service, a dollar amount or a percent of the price, or none. The client pays it by card when booking (no card fee is added) and it sits on their account credit: checkout fills it in as Account credit so it comes off the price; a cancellation before your cancellation policy's window (by you, or by the client from their email link) refunds it to the card; a late cancellation or a no-show that's charged keeps it ("Kept deposit" receipt), and the fee is lowered by it. Choosing not to charge the fee refunds it. A moved visit keeps its deposit. If the card isn't finished in 30 minutes the time is let go. Clients agree to your cancellation policy before booking, get a confirmation email with a link to change or cancel until 24 hours before, and the business is emailed too. A client who owes a no-show or late-cancel charge can't book online; they're told by email. The client portal (/portal/<name>, turned on there too) lets clients sign in with a code emailed to them to see visits, forms and receipts (print, download as a PDF or email to themselves), pay what they owe by card (unpaid invoices, including balances carried over from QuickBooks, on the invoice's pay page; no-show and late-cancel fees right there, recorded as a sale; the credit card surcharge applies; needs Stripe connected), and change their email address (a code goes to the new address and the old one is told). When the portal is on for everyone, confirmation, reminder, invoice, receipt and first-visit thank-you emails link to it. To try it with a few clients first, choose Testing: only clients you invite can sign in, and the portal stays out of other emails and off the booking and business pages. Invite someone from their client page (Client portal, Invite to the client portal; an optional personal note goes at the top of the email). When you choose On for everyone, Invite all clients emails the invitation to every client with an email address who hasn't had one (one email per address). Statements for insurance: in the portal, clients pick the dates (and the person, when several share an email) and get a statement of their services with the date, service, provider and what they paid (after discounts, less refunds; package, gift certificate and account credit payments are noted), with a total, to print or save as a PDF for their insurance. Products aren't listed. Set what goes on it under More, Statements for insurance: your tax ID (EIN), business NPI, address, and each provider's license number and NPI. A client signed in to the portal who taps Book an appointment gets their name, email and phone filled in, and the visit always goes on their own client record. Family members who share one email pick who it's for; Not (name)? empties the fields for someone else. If they type a different phone number they can save it to their record; a different email is used for that booking only. The portal also has Book a class and See memberships, each only when you offer it online; classes, class packs and memberships go on their own record too, the emails go to the address on it, and a changed phone number is saved to it. The portal has a Gift certificates box when you sell them online: Buy a gift certificate fills in their name and email (a change is for that gift only), the sale goes on their record, and the gifts they bought are listed with Send it again (up to 3 emails a day; the code and what was spent are not shown). Members see a Membership box: whoever pays sees the plan, what is due and the next payment, and Open my membership with no second code; others on the plan see the plan, its status and their own check-in code. Others on the plan who are 18 or older also book and cancel their own classes there (asked for a date of birth once if there is no signed health history); for anyone under 18, the person who pays books. A late fee goes on the membership. A wrong date is cleared on the client's page, under Birthday and referral. Clients who can use workouts see a Workouts box in the portal with what is next, their last workout and any new answer from their trainer; Open workouts needs no second code. If they pick a provider who can't see their record, they're asked to agree first (it then shows under Sharing on the client page). The waitlist works the same way.`,
  },
  {
    id: "email",
    title: "Email and reminders",
    paths: ["/email", "/texting"],
    keywords: ["email", "reminder", "reminders", "smtp", "gmail", "ses", "not sending", "didn't get", "spam", "test email", "confirmation", "text", "texts", "text message", "sms", "stop"],
    text: `More, Email and reminders: 1. pick your email (Gmail, Yahoo, iCloud, Outlook, Amazon SES or Other) and enter the address and its app password or SMTP details; 2. send a test email; 3. turn on reminders and choose how many hours before. Recent emails at the bottom shows what was sent or failed. If emails don't arrive: send the test, check spam, check the app password (Gmail needs an App password, not your normal password, with 2-Step Verification on), and look at Recent emails for the error. For health care, use a provider that signs a HIPAA agreement (Amazon SES under the AWS agreement; not free Gmail). Reminder texts: tick Send reminder texts in the same place (no email account needed). Texts go only to clients who agreed: they tick Text me reminders when booking online, or staff tick Text appointment reminders on the client's page after the client says yes. Each business needs its own texting number, approved by the phone carriers; without one the box can't be ticked (email info@bcswellnessmhk.com to ask for one). While a number is being approved, clients can already agree when they book, and texts start after. Texts start with your business name, and give only the date and time and how to change it. A client who replies STOP gets no more texts (their tick box turns off); a new phone number needs their OK again. Recent texts shows what was sent or why not. Texting is an add-on (More, Texting): $25 once to set up, then $15 a month with 500 texts from the day the phone carriers approve the business's own number; past 500 the owner chooses 3 cents a text or stopping until next month. The setup charge is refunded if they won't approve it.`,
  },
  {
    id: "checkout",
    title: "Checkout and sales",
    paths: ["/checkout", "/quick-sale", "/sales", "/sales/:saleId"],
    keywords: ["checkout", "check out", "sale", "sell", "pay", "payment", "receipt", "tip", "discount", "cash", "card", "split", "quick sale", "refund", "void", "change"],
    text: `Check out from the visit on the Schedule (Check out), or New sale / Quick sale from Home or Sales. Add items (services, products, packages, gift certificates, custom items), a discount and tip, then one or more payments (cash with change, check, Venmo, Cash App, card on another machine, card by Stripe, a package session, a gift certificate or account credit) and Complete sale. Sales lists every sale by date; open one for the receipt, to refund it (all or part, how it was paid back), or to undo a refund written down by mistake. Quick sale is a tap-to-add screen for products and packages.`,
  },
  {
    id: "venmo-qr",
    title: "Venmo and Cash App",
    paths: ["/payments"],
    keywords: ["venmo", "cash app", "cashtag", "qr", "qr code", "scan", "won't scan"],
    text: `Add your Venmo username and Cash App $cashtag under More, Payments packages and products, Getting paid. At checkout, choosing Venmo or Cash App shows a QR code with the amount filled in. The client scans it with the phone's regular Camera app (not the scanner inside Venmo, which only reads Venmo's own codes), taps the link, and pays. Or send them the link shown under the code. Choose Complete sale once you see the payment arrive. If the camera won't read it: hold the phone 6 to 12 inches away, cut glare, or tap the link.`,
  },
  {
    id: "cards",
    title: "Card payments (Stripe)",
    paths: ["/online-gifts", "/card/:token", "/pay/:token"],
    keywords: ["stripe", "card", "credit card", "debit", "tap to pay", "card fee", "publishable", "secret key", "declined"],
    text: `Card payments go through your own Stripe account: add its publishable and secret keys under More, Sell gift certificates online, 1. Stripe. Then cards work for gift certificates bought online, invoice pay links, and card payments at checkout (a QR code or link the client opens on their phone). Card numbers are typed only into Stripe's form, never into the app. If a card is declined, the client tries another card or pays another way. Refunds of Stripe payments go back through Stripe from the receipt.`,
  },
  {
    id: "packages",
    title: "Packages",
    paths: ["/packages", "/payments"],
    keywords: ["package", "packages", "prepaid", "sessions", "bundle", "punch card", "sessions left", "liability"],
    text: `Set up packages (name, number of sessions, price, which services) under More, Payments packages and products, Packages. Sell one at checkout; using a session is a payment choice at a later checkout. A package bought before the app can be added on the client's page with its sessions left and value. Unused sessions can be refunded from the client's page, which closes the package. The Packages report shows sessions left and the prepaid balance you owe (a short-term liability until used).`,
  },
  {
    id: "gifts",
    title: "Gift certificates",
    paths: ["/gift-certificates", "/gift-certificates/:giftId", "/online-gifts", "/gift/:slug"],
    keywords: ["gift", "gift certificate", "gift card", "voucher", "balance", "redeem", "expire", "expiration", "sell online"],
    text: `Sell a gift certificate at checkout: amount, design, from and for, a message, and how to give it (print, email now or on a date). The gift helper suggests designs and words. Gift certificates lists them all; look one up by code, see its balance, print or email it again, or void it. Clients use one as a payment at checkout. Expiration follows your state's law (set your state under More, Branding; the choice for new certificates is on the Gift certificates screen). To sell online by card, More, Sell gift certificates online: connect Stripe, choose set amounts or a range, and share your page /gift/<name>.`,
  },
  {
    id: "fees-policy",
    title: "Cancellation policy, no-show and late-cancel fees",
    paths: ["/payments"],
    keywords: ["cancellation policy", "no-show", "no show", "late cancel", "fee", "fees", "policy", "24 hours", "owed"],
    text: `More, Payments packages and products, Cancellation policy and fees: the no-show and late-cancel fees (or full price), how many hours before counts as late, and anything else for the policy. The policy shows on online booking, in confirmation and reminder emails, and on your website if it uses it. A fee owed shows on the client's page and the visit, with a button to charge it at checkout. Until it's paid, the client can't book online.`,
  },
  {
    id: "services",
    title: "Services and prices",
    paths: ["/services"],
    keywords: ["service", "services", "price", "prices", "length", "duration", "minutes", "menu", "add service"],
    text: `More, Services: add a service with its name, length in minutes and price, pick from suggested services for your business type, or turn one off. Online booking settings choose which services clients can book. A client can have their own price for a service, set on the client's page.`,
  },
  {
    id: "invoices",
    title: "Invoices",
    paths: ["/invoices", "/invoices/new", "/invoices/:invoiceId", "/invoices/unpaid"],
    keywords: ["invoice", "invoices", "bill", "billing", "owe", "overdue", "unpaid", "repeat invoice", "pay link", "record payment", "aging", "monthly billing", "bill monthly", "invoice monthly", "monthly invoice", "once a month", "every month"],
    text: `Invoices, New invoice: bill to a client or organization, dates, lines for what you're charging, and a message. Send it by email (needs Email and reminders set up), print it, or copy the pay link to text it. On an invoice: Record a payment (check, transfer, Zelle, Venmo, Cash App, cash, card) for part or all, with a picture of the check or payment screen if you like (Add a picture, there or later under Payments; for a checkout sale, on its receipt under Sales; up to 5, only for your team, never shown to the client), copy it for next time, or make it repeat (weekly, every 2 weeks, monthly, as drafts or emailed). Overdue reminders can go out automatically. Unpaid by age shows who still owes you. Invoice settings hold your business details, how to pay, and the next number. Monthly billing: on a client's page, under Monthly billing, tick Bill monthly; their visits then show "Bill monthly" on the schedule instead of needing checkout, and on the 1st a draft invoice lists last month's visits (one line each, at their price) and any no-show fees for you to review and send. Make the invoice now does it at once. Visits then show Invoiced, and Paid once the invoice is paid.`,
  },
  {
    id: "accounting",
    title: "Accounting, expenses and reports",
    paths: ["/accounting", "/accounting/expenses", "/accounting/mileage", "/accounting/reports/:reportId"],
    keywords: ["accounting", "report", "reports", "profit", "loss", "expense", "expenses", "receipt photo", "mileage", "tax", "sales tax", "tips", "bookkeeping", "cash basis", "accrual", "export", "quickbooks", "estimated tax", "quarterly tax", "irs", "bank", "bank connection", "bank feed", "connect bank", "plaid", "statement", "reconcile"],
    text: `Accounting has the reports: Profit and loss, Month by month, Money in and out, Sales by service and product, Expenses by category, Sales tax, Tips, What you owe clients, Top clients and Mileage log. Each opens in one tap with a period to choose, and can be downloaded. Add expense (amount, date, category, paid to, a receipt photo) and repeating expenses are under Accounting, Expenses; Log a trip is under Mileage. Cash or accrual (how reports count income) is chosen on the Accounting screen by an owner or admin; use the method you file taxes with. Accounting, The books, Quarterly estimated taxes works out what to pay each quarter (from this year's profit so far, or the safe harbor from last year's tax), shows the due dates and keeps the payments made; once saved, the owner gets an email 7 days before each due date and a home-screen card until it's paid. It is an estimate, not tax advice. Accounting, The books, Bank and card accounts: upload a bank or card statement, sort each line, and reconcile each month. Connect your bank (on the same screen) brings the bank's lines in by themselves each day, matched and sorted like a statement; it's included in the plan for up to 5 accounts ($2 a month for each one after), only for businesses where HIPAA doesn't apply, with a choice of how far back to start (up to 2 years), Refresh now, and Remove (lines already in stay). For tax decisions, ask an accountant.`,
  },
  {
    id: "retention-marketing",
    title: "Customer retention and marketing",
    paths: ["/retention", "/bring-back", "/marketing", "/marketing/designs", "/marketing/campaigns", "/marketing/automatic", "/marketing/rewards", "/marketing/page", "/marketing/planner", "/marketing/social", "/marketing/ads"],
    keywords: ["retention", "bring back", "come back", "rebook", "marketing", "post", "social", "flyer", "business card", "campaign", "newsletter", "birthday", "rewards", "loyalty", "referral", "review", "ads", "planner", "design", "facebook", "instagram", "schedule post", "connect"],
    text: `Bring clients back lists who's past their usual time and hasn't booked, with one tap to book, call or text. Customer retention has the numbers, automatic emails (we miss you, first-visit thank-you, birthday: the birthday comes from the date of birth on the client's intake form, or add it on their page) and loyalty and referral rewards. Marketing has the design studio (social posts, stories, covers, flyers, business cards with your logo and colors), email campaigns (send now or at a day and time; afterward each campaign lists who got it and when; Email campaigns also sets the most marketing emails a client gets in 7 days), a public business page, a post planner and ads with a code to see which bookings each ad brought. Write it with AI (owner, admin or manager): in the post planner above the Caption, and in the design studio above the Headline (not on business cards), type a few words like "holiday special, 20% off massages" and tap Write 3 ideas; each caption has the business's name, a couple of emojis, a line asking people to book and hashtags (one mentions gift certificates when you sell them); Use idea puts it in, Undo puts back what was there. Leave out client names and health details. It shares the business's daily AI limit with Help. Facebook and Instagram (Marketing): the owner connects the business's own Facebook Page and the Instagram linked to it once (Instagram must be a professional account linked to the Page); then the owner, admins and managers post a planner post now or schedule it. A post that fails shows the reason with Try again, and the owner gets an email. Emails go from your business email, so set up Email and reminders first.`,
  },
  {
    id: "team",
    title: "Team and roles",
    paths: ["/team", "/agreement"],
    keywords: ["team", "staff", "employee", "invite", "add someone", "role", "roles", "permission", "front desk", "bookkeeper", "accountant", "manager", "admin", "remove"],
    text: `Team, Add someone: their email, name and what they do; they get an invitation and join with their own account (and sign the confidentiality agreement). Roles: Owner and Admin see everything; Manager runs daily work and reports; Staff (providers) see their own clients, schedule and checkout; Front desk books, checks out and keeps client contact details (but can't read or write SOAP notes); Bookkeeper sees money only, never health details; Accountant (pick Bookkeeper or accountant, then Accountant) only looks: every report, the books and downloads, changing nothing and never seeing client names or health details. Give each person the lowest role that fits. An unfinished sign-up can be removed so they can start again from the same link.`,
  },
  {
    id: "account-security",
    title: "Signing in, two-step codes and security",
    paths: ["/account", "/account/two-step"],
    keywords: ["sign in", "login", "log in", "password", "forgot", "code", "two-step", "verification", "locked", "pin", "device", "remember", "security"],
    text: `Health-care businesses require two-step sign-in: after your password, a 6-digit code is emailed to you (it works once, for 10 minutes). Tick remember this device to skip codes there for 30 days. No code? Check spam, wait a minute and ask for a new one, and make sure it's the email on your account. Account and security has your profile, password, signed-in devices (sign out the others) and two-step sign-in. After a few wrong passwords the account locks for a while. Forgot your password? Choose Forgot password? on the sign-in screen: a link is emailed (it works once, for 1 hour); the new password signs you out everywhere, and the two-step code is asked at your next sign-in. The app locks after 15 minutes idle; your PIN or password opens it again.`,
  },
  {
    id: "business-setup",
    title: "Branding, modules, import and install",
    paths: ["/branding", "/modules", "/import", "/install", "/getting-started"],
    keywords: ["logo", "brand", "branding", "color", "name", "state", "modules", "turn on", "turn off", "hide", "getting started", "checklist", "set up", "import", "quickbooks", "google calendar", "square", "vagaro", "mindbody", "massagebook", "jane", "clinicsense", "spreadsheet", "csv", "excel", "install", "home screen", "app"],
    text: `More, Branding: logo, the name shown in the app, color and your state (used for gift certificate rules). More, Modules lists every tool and part under the kind of business it belongs to, each on or off: Every business (Scheduling, Marketing & Ads, Point of Sale, Customer Retention, Accounting, Email and reminders); Health care (Intake forms, SOAP notes, Statements for insurance, Insurance billing where HIPAA applies); Gyms and studios (Memberships, Group classes, Check in members, Workouts, Personal training forms, Levels or belts); Tutoring and lessons (Lessons); Lash, brow and waxing (Beauty form and patch tests); Software company (Software subscriptions). They start on or off by business type, and Check the usual ones for my type puts that back (then Save tools). You can mix them. Nothing is deleted when something is off. With Intake forms off, clients aren't asked for a health history or consent; services marked as personal training, or as lash, brow, waxing or tanning, still get their own forms. With Scheduling or Point of Sale off, the Schedule or Sales tab leaves the main menu. More, Getting started is the setup checklist (services and prices, working hours, email, online booking, Stripe, clients, team): each step ticks itself off when it's done, "I don't need this" skips one, and it also shows on the owner's home screen until everything's done or it's hidden. More, Import has one button: choose files (several at once, or a .zip) exported from QuickBooks, Google Calendar, Square, Vagaro, MassageBook, Mindbody, Jane, ClinicSense, a bank or card, or any spreadsheet. Each file is recognized as clients, balances, services, products, packages, gift certificates, appointments or expenses; check what was found (Check and fix lets you change what a file has and which columns hold what), then one Import button brings everything in, in the right order. Anything already here is skipped; existing clients only get missing details filled in, never overwritten. Owners and admins import; bookkeepers can import expenses only. New businesses can tick "Bring my information over" at the end of setup. More, Install on your phone puts the app on your home screen.`,
  },
  {
    id: "plan-data",
    title: "Your plan, your data and closing",
    paths: ["/plan", "/your-data"],
    keywords: ["plan", "subscription", "price", "billing", "trial", "cancel subscription", "solo", "team", "yearly", "download", "export data", "your data", "close business", "delete"],
    text: `More, Your plan (owners): free 30-day trial, then Solo, $49 a month for 1 person, or Team, $99 a month for up to 5 people, plus $20 a month for each 5 more people and for each extra location. Everything but texting is included (forms, notes, accounting, HR, and the live bank connection for up to 5 accounts, $2 a month for each after). Accountants join free. Pay month to month, or for the year up front (12 months for the price of 10); no commitment either way. Pay or change your card and see invoices there. More, Your data downloads everything in one file. Closing the business is under Your data: the plan ends at the end of the paid month or year, and the business can be reopened for 30 days. Questions about the plan: info@bcswellnessmhk.com.`,
  },
  {
    id: "fees",
    title: "Prices and fees",
    paths: ["/fees"],
    keywords: ["fees", "prices", "how much", "cost", "what does it cost", "hidden fees", "charge"],
    text: `The Prices and fees page (linked from Your plan) works out what your business would pay for its number of people, places and connected bank accounts, and lists every price, what's included and what's never charged. Card payments go through your own Stripe account, and Stripe charges its own fee.`,
  },
  {
    id: "bank-books",
    title: "Bank lines and reconciling",
    paths: ["/accounting/books/bank"],
    keywords: ["bank", "reconcile", "reconciling", "transfer", "match", "matched", "statement", "sort", "rule", "undo", "difference"],
    text: `Accounting, Books, Bank and cards: bring in a bank or card file (or connect the bank), then sort each line. Lines that match your books are matched by themselves, and rules you make sort the rest. A transfer between your own accounts is recognized: if it says "Looks like a transfer", tap "Yes, it's a transfer". Each sorted line says why, with Undo beside it. Money from a card machine that isn't Stripe is Card machine deposit (with its fees, if they were taken out first). Starting your books: Accounting, Books, Opening balances asks what each account really held the day before; it replaces what the app had from before that date, and saving again replaces it. Sales and expenses also entered in QuickBooks: Accounting, Books, In your other books leaves out a period's individual sales and its expenses so they don't count twice (never sales with a package, gift certificate or account credit; receipts stay; they can be put back). Reconcile goes in 4 steps: enter the statement's date and ending balance, sort every line up to that date, compare (it lists likely reasons for a difference), then finish.`,
  },
  {
    id: "insurance",
    title: "Insurance billing",
    paths: ["/insurance", "/insurance/claims/:claimId", "/clients/:clientId/insurance"],
    keywords: ["insurance", "claim", "claims", "cms-1500", "cms 1500", "hcfa", "denied", "denial", "payer", "icd", "cpt", "workers comp", "auto accident", "secondary insurance", "eob", "insurance card", "member id", "insurance to check"],
    text: `Bill health, auto and workers' comp insurance on paper CMS-1500 claims. It starts off: turn on Insurance billing in More, Modules (health businesses only). In More, Insurance billing, add the insurance companies and your procedure codes (typed by you; the CPT list belongs to the AMA and isn't included). Your tax ID, address and NPI numbers come from Statements for insurance. Clients fill in their insurance themselves: with Insurance billing on, the intake forms include an Insurance part (their details, one or two insurances, card photos, an accident, and signed permission to bill). It shows on the client's page as Insurance to check: compare it with the card and tap It matches: use it (the front desk can do this). Clients already here are asked once, and can fill in what's on file after typing their date of birth. Change the permission wording under Intake forms. In the SOAP note, For the insurance claim: add diagnosis codes and tick what you did; signing makes a draft claim. Or open the client, Insurance and claims: add or change their coverage and details, tick the visits, and Start the claim. Save and check the claim lists what's missing before you send it. Print it onto the red CMS-1500 (02/12) form at 100% size (try plain paper first; move the typing under Printing on the form), or use the box-by-box list to type it into the insurer's website. Then mark it as sent. When the insurer answers, add what it paid, wrote off and left for the client, or Denied. Payments go into your books and reports by themselves, and a claim for the client's second insurance is made for you. Denied claims and those with no answer in 30 days are under To follow up; Correct it and send again fixes one. Claims aren't sent electronically. Only the client's own providers see claims, not the front desk or the bookkeeper.`,
  },
  {
    id: "time-clock",
    title: "Time clock",
    paths: ["/time-clock"],
    keywords: ["time clock", "clock in", "clock out", "hours", "timesheet", "break", "lunch", "overtime", "hourly"],
    text: `More, Time clock. The owner or an admin turns it on for each person paid by the hour. They get Clock in on their home screen, with paid and unpaid breaks, and see their own hours. A break of 20 minutes or less always counts as paid (federal law). Overtime is over 40 hours in a week, Sunday to Saturday; some states have more rules, so check yours. Owners and admins can add a missed shift, fix one (Fix) or remove one, and download the hours for payroll.`,
  },
  {
    id: "report-problem",
    title: "Report a problem",
    paths: ["/report-problem"],
    keywords: ["report", "problem", "bug", "broken", "not working", "support", "contact", "error"],
    text: `Open Help on the screen that isn't working and tap Report a problem, or go to More, Report a problem. Say what you tapped and what happened; leave out client names and health details. It goes straight to the people who make No SAS Business, and the answer shows on the same page.`,
  },
  {
    id: "activity",
    title: "Activity log and privacy",
    paths: ["/activity", "/emergency-access"],
    keywords: ["activity", "log", "audit", "who did", "privacy", "hipaa", "breach", "emergency access", "health information"],
    text: `More, Activity log shows who did what and when; it's checked daily and alerts owners if anything looks tampered with. Emergency access uses are listed there for review. Health details are encrypted, never put in emails, texts or AI messages, and each person sees only what their role needs.`,
  },
  {
    id: "not-yet",
    title: "What the app doesn't do yet",
    paths: [],
    keywords: ["text confirmation", "two-way", "electronic claims", "clearinghouse", "payroll", "paychecks", "post to instagram", "post to facebook", "quickbooks export"],
    text: `Not available yet: texts other than appointment reminders (booking confirmations, changes, two-way texting; copy a link to text it yourself); sending insurance claims electronically (paper CMS-1500 claims work; see Insurance billing); payroll (on hold); posting straight to Instagram or Facebook (download the design and post it); exporting to QuickBooks. Don't suggest add-ons or settings for these; say they aren't in the app yet and suggest emailing info@bcswellnessmhk.com to ask for them.`,
  },
  {
    id: "troubleshooting",
    title: "When something doesn't work",
    paths: [],
    keywords: ["error", "doesn't work", "not working", "broken", "problem", "stuck", "wrong", "blank", "won't load", "slow", "bug", "something went wrong", "error code", "old version", "update"],
    text: `First: reload the page (on a phone, close and reopen the app). An old copy can stay on a phone after an update; reloading gets the new one. "Something went wrong (error code ...)" means the server hit a problem: try again, and if it repeats, send the error code to info@bcswellnessmhk.com. "Your role can't..." means ask the owner for access. Buttons that stay greyed out need something filled in or ticked first (the screen says what). Emails not arriving: see Email and reminders. No open times online: see Working hours and Online booking. A payment that won't go through: try another method, or for cards check Stripe is connected.`,
  },
];

/** The guide section whose screen this is, for the coach's context. */
export function guideForPath(path: string): GuideSection | undefined {
  const clean = path.split("?")[0]!.replace(/\/+$/, "") || "/";
  const matches = (p: string) => new RegExp(`^${p.replace(/:[a-zA-Z]+/g, "[^/]+").replace(/\//g, "\\/")}$`).test(clean);
  return APP_GUIDE.find((s) => s.paths.some(matches));
}

/** The guide as text for the AI coach's instructions. */
export function guideText(): string {
  return APP_GUIDE.map((s) => `## ${s.title}\n${s.text}`).join("\n\n");
}

/** The best-matching sections for a question (built-in coach): by keywords, then the screen. */
export function searchGuide(question: string, path?: string, limit = 2): GuideSection[] {
  const q = ` ${question.toLowerCase().replace(/[^a-z0-9$' -]+/g, " ")} `;
  const scored = APP_GUIDE.map((s) => {
    let score = 0;
    for (const k of s.keywords) if (q.includes(k.length <= 3 ? ` ${k} ` : k)) score += k.includes(" ") ? 3 : 2;
    if (q.includes(s.title.toLowerCase())) score += 3;
    // The thing asked about outweighs the action ("sell a package" is about packages, not checkout).
    for (const w of s.title.toLowerCase().split(/[^a-z]+/)) if (w.length > 3 && q.includes(` ${w.replace(/s$/, "")}`)) score += 2;
    return { s, score };
  })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((x) => x.s);
  if (scored.length) return scored;
  const here = path ? guideForPath(path) : undefined;
  return here ? [here] : [];
}
