/**
 * nosasbusiness.com: one page for each business type (owner, 2026-12-24), saying what the app does for it.
 * Only what the app really does today; see packages/core/src/app-guide.ts. scripts/build-pages.ts makes the pages.
 */
export interface Shot { file: string; alt: string; caption: string }
export interface BusinessPage {
  /** The app's business type (packages/core/src/templates.ts). */
  template: string;
  slug: string;
  /** Page heading. */
  title: string;
  lead: string;
  intro: string;
  features: Array<{ name: string; text: string }>;
  shots: Shot[];
  /** Said plainly: what it doesn't do, where people would expect it. */
  note?: string;
}

const booking = (who: string, what = "an appointment") => ({ name: "Online booking", text: `${who} pick a service, a person and an open time from your own booking page. They get an email when ${what} is booked, moved or cancelled, and a reminder before it.` });

export const BUSINESS_PAGES: readonly BusinessPage[] = [
  {
    template: "medical", slug: "medical-dental", title: "For medical and dental practices",
    lead: "Scheduling, forms, notes and billing for a small practice, in one private place.",
    intro: "Made for doctors, dentists, chiropractors, physical therapists and acupuncturists who want less paper and fewer programs.",
    features: [
      booking("Patients"),
      { name: "Forms before the visit", text: "Patients fill in their health history, consent and insurance on their phone and sign there. The visit shows when a form is still needed." },
      { name: "Notes for your specialty", text: "SOAP notes with the parts your specialty uses, such as segments adjusted, range of motion, or points and needles. A signed note is locked; add to it with an addendum." },
      { name: "Insurance claims on paper", text: "Fill in and print CMS-1500 claims for health, auto and workers' comp, checked before they print, then keep track of what each insurer paid or denied." },
      { name: "Statements for insurance", text: "Give patients a statement they can send to their own insurance." },
      { name: "Built with HIPAA in mind", text: "Health details are encrypted, everyone signs in with a code as well as a password, and the app records who looked at what." },
      { name: "The right access for each person", text: "The front desk books and checks out without reading notes. The bookkeeper sees money, never health details." },
      { name: "Patient portal", text: "Patients see their visits, forms and receipts, and book again." },
    ],
    shots: [
      { file: "medical-schedule", alt: "The day's schedule on a phone, with patients, times and which visits still need forms.", caption: "The day at a glance, with forms still needed" },
      { file: "medical-note", alt: "A visit note on a phone, with boxes for what the patient said and what was found.", caption: "Notes with the parts your specialty uses" },
    ],
    note: "Claims are printed on paper; the app doesn't send them electronically yet.",
  },
  {
    template: "massage", slug: "massage", title: "For massage therapists",
    lead: "Booking, intake forms, notes and payments, solo or with a team.",
    intro: "For the work between the sessions as much as the sessions themselves.",
    features: [
      booking("Clients"),
      { name: "Intake forms on their phone", text: "Health history and consent, signed before they arrive. Clients tap where it hurts on a body map." },
      { name: "SOAP notes that start themselves", text: "The spots and words from the client's form are already in the note. Add areas, pressure and techniques, then sign." },
      { name: "Packages and gift certificates", text: "Sell a package of sessions and see what's left on each. Sell gift certificates at the desk or online, printed or emailed." },
      { name: "Checkout in a few taps", text: "Card, cash, check, Venmo, Cash App, a package, a gift certificate or account credit, with a tip." },
      { name: "Fill the empty times", text: "A waitlist emails everyone who fits when someone cancels, and one tap makes a post of today's open times." },
      { name: "Bring clients back", text: "See who is past their usual time. Send \"we miss you\", thank-you and birthday emails on their own." },
      { name: "Rooms and team", text: "Two visits never share a room. Each therapist sees their own clients, and a client can be shared when they say yes." },
    ],
    shots: [
      { file: "massage-schedule", alt: "The day's schedule on a phone, with massage visits and their times.", caption: "Your day, with who's next" },
      { file: "massage-form", alt: "A client's health history form on a phone, with a body map to tap where it hurts.", caption: "Clients tap where it hurts" },
    ],
  },
  {
    template: "wellness", slug: "gyms-fitness", title: "For gyms, trainers and wellness",
    lead: "Memberships, check-in, classes, workouts and personal training together.",
    intro: "For gyms, personal trainers and med spas that would rather run one app than four.",
    features: [
      { name: "Memberships that bill themselves", text: "Monthly or yearly plans, family plans, sign-up fees and freezes. Members join online, sign the waiver and pay by card; a failed card is tried again and they're told." },
      { name: "Check-in", text: "Scan a member's code with a scanner or the phone's camera. It says who can come in and why not." },
      { name: "Group classes", text: "A weekly class schedule with a most-people limit and a waitlist. Members book from their phone, and anyone can buy a drop-in." },
      { name: "Workouts on their phone", text: "Put a QR sign on each machine. Members scan it to see how to use it, watch your clip and log their sets." },
      { name: "Programs and progress", text: "Trainers build programs, see what was done, and answer form-check videos members send them." },
      { name: "Personal training forms", text: "A training intake with a health screening and signed consent, and a short visit form with the plan for next time." },
      { name: "Know your members", text: "Members gained and lost, busy hours, class attendance, and who hasn't been in lately." },
      { name: "Private when it's health", text: "Forms and notes are encrypted and seen only by the client's own trainers and providers." },
    ],
    shots: [
      { file: "fitness-members", alt: "The members list on a phone, with each person's plan and whether it's active.", caption: "Who's a member, and on which plan" },
      { file: "fitness-classes", alt: "The week's group classes on a phone, with times and how many are booked.", caption: "This week's classes" },
    ],
  },
  {
    template: "studio", slug: "yoga-dance-martial-arts", title: "For yoga, dance and martial arts studios",
    lead: "Classes, memberships and every student's level in one app.",
    intro: "For yoga, Pilates and barre, dance, martial arts, gymnastics and cheer.",
    features: [
      { name: "Class schedule", text: "Classes that repeat each week, with the instructor, room and most people. Swap in a substitute, or cancel one date and everyone booked is emailed." },
      { name: "Students book themselves", text: "From their phone, with a waitlist when a class is full. Drop-ins pay online." },
      { name: "Memberships and family plans", text: "Unlimited or a set number of classes, monthly or yearly, one person or the whole family, charged to their card." },
      { name: "Belts and levels", text: "Start from a ready list or name your own. Each student's level and the dates they earned them are on their page, and they see it too." },
      { name: "Waivers signed at sign-up", text: "Students read and sign on the screen. A parent signs for anyone under 18." },
      { name: "Check-in and rosters", text: "Check people in at the door or from the class list, and mark who didn't show." },
      { name: "See what's working", text: "Which classes fill up, which instructors draw a crowd, and who has stopped coming." },
      { name: "Private lessons too", text: "One-on-one lessons on the same schedule. An instructor or room is never booked twice." },
    ],
    shots: [
      { file: "studio-classes", alt: "A martial arts studio's class schedule on a phone.", caption: "The week's classes" },
      { file: "studio-levels", alt: "A studio's list of belts on a phone, from white belt up.", caption: "Your own belts or levels" },
    ],
  },
  {
    template: "lessons", slug: "tutoring-music-lessons", title: "For tutors and music teachers",
    lead: "Lessons, parents and practice, without the string of texts.",
    intro: "For tutoring, music, voice, language and art lessons.",
    features: [
      { name: "Parents and their students", text: "The parent books, pays and gets the emails. Each child has their own page, lessons and notes. Adult students can be on their own." },
      { name: "A note after each lesson", text: "Write what you covered and what to practice. The parent sees both online. A private note stays with you." },
      { name: "Attendance", text: "Mark came, late or missed in one tap, right from the schedule." },
      { name: "Missed lessons, your way", text: "Charge it, don't charge it, or owe a make-up. You choose each time, and the app counts the make-ups owed." },
      booking("Parents", "a lesson"),
      { name: "Same time every week", text: "Set a lesson to repeat, and skip only the dates that don't work." },
      { name: "Packages and monthly bills", text: "Sell a set of lessons up front, or send one bill at the end of the month." },
      { name: "More than one teacher", text: "Each teacher has their own schedule and sees notes only for their own students." },
    ],
    shots: [
      { file: "lessons-list", alt: "The Lessons page on a phone, with students and the make-up lessons they are owed.", caption: "Your students, and make-ups owed" },
      { file: "lessons-note", alt: "A lesson note on a phone, with what was covered and what to practice.", caption: "What you covered, and what to practice" },
    ],
  },
  {
    template: "beauty", slug: "lash-brow-waxing", title: "For lash, brow and waxing studios",
    lead: "Bookings, beauty forms and patch tests, taken care of.",
    intro: "For lash and brow artists, waxing and sugaring, and spray tans.",
    features: [
      { name: "A form made for beauty", text: "Allergies, skin conditions, and medicines and products that affect skin, with a consent clients sign on their phone. It's asked again each year." },
      { name: "What to check first", text: "A glue allergy, a recent reaction or Accutane shows on the client's page before you start." },
      { name: "Patch test reminders", text: "You're warned when a patch test is missing or out of date. You set how many months it lasts, and it never blocks a booking." },
      booking("Clients"),
      { name: "Deposits", text: "Ask for a deposit when they book. It comes off the price, and your cancellation policy decides if it goes back." },
      { name: "Fills and repeat visits", text: "Book the next fill at checkout, or set it to repeat. See who is overdue for one." },
      { name: "Packages and gift certificates", text: "Sell a set of visits, or a gift certificate at the desk or online." },
      { name: "Posts and flyers", text: "Make a post in your colors, or share today's open times with a link to book." },
    ],
    shots: [
      { file: "beauty-form", alt: "The beauty form on a client's phone, asking about allergies.", caption: "Clients fill it in on their phone" },
      { file: "beauty-visit", alt: "A lash visit on a phone, with a warning that no patch test is on record.", caption: "A warning when a patch test is missing" },
    ],
  },
  {
    template: "salon", slug: "salons-spas-barbers", title: "For salons, spas and barbers",
    lead: "Fill the chair, check out fast and keep them coming back.",
    intro: "For hair salons, barber shops, nail salons, skin care and day spas.",
    features: [
      booking("Clients"),
      { name: "Everyone's schedule side by side", text: "See the whole team's day, by person or by room, without double bookings." },
      { name: "Fewer no-shows", text: "Email reminders, deposits and a cancellation policy clients agree to when they book." },
      { name: "Fast checkout", text: "Services, products and a tip in one sale. Card, cash, Venmo, Cash App, packages and gift certificates." },
      { name: "Fill last-minute openings", text: "Cancelled? The waitlist is emailed at once. You can also post or email today's open times." },
      { name: "Loyalty and referrals", text: "Rewards for regulars and for the friends they send, plus birthday and thank-you emails." },
      { name: "Gift certificates online", text: "Pick a design, add a message, and it's emailed or printed." },
      { name: "Your own booking page", text: "Your logo, colors, services and prices, with a QR code for the window." },
    ],
    shots: [
      { file: "salon-booking", alt: "A salon's booking page on a client's phone, with services and prices.", caption: "What your clients see when they book" },
      { file: "salon-schedule", alt: "A salon's day on a phone, with haircuts and color.", caption: "The day's appointments" },
    ],
  },
  {
    template: "restaurant", slug: "restaurants-cafes", title: "For restaurants, cafés and food trucks",
    lead: "Sell, promote and keep the books, from the counter or the truck.",
    intro: "For small restaurants, cafés, bakeries, caterers and food trucks that want simple tools.",
    features: [
      { name: "Tap-to-add checkout", text: "Your items as buttons. Tap, add a tip, take the payment." },
      { name: "Many ways to pay", text: "Cash with change, card, Venmo and Cash App, with the amount already in the QR code." },
      { name: "Catering invoices", text: "Bill an event or a weekly order by email, take part payments, and send reminders on their own." },
      { name: "Gift certificates", text: "Sell them at the counter or online, and see what's left on each." },
      { name: "Specials by email", text: "Send today's special to customers who said yes, and make the post and flyer to match." },
      { name: "Your team's hours", text: "A time clock with breaks and overtime, new-hire paperwork, and reports of sales, tips and sales tax." },
      { name: "Bills and receipts", text: "Snap a picture of a receipt, track what you owe suppliers, and see profit month by month." },
    ],
    shots: [
      { file: "restaurant-quick-sale", alt: "The Quick sale screen on a phone, with coffee and food items to tap.", caption: "Tap what they're having" },
      { file: "restaurant-sales", alt: "The list of today's sales on a phone.", caption: "Every sale, as it happens" },
    ],
    note: "It doesn't have table maps, kitchen tickets or online food ordering.",
  },
  {
    template: "retail", slug: "retail-shops", title: "For shops and online sellers",
    lead: "Ring it up, know your numbers and bring customers back.",
    intro: "For stores, boutiques, craft sellers and small online shops.",
    features: [
      { name: "Quick sale", text: "Your products as buttons on your phone or computer, with sales tax worked out." },
      { name: "Many ways to pay", text: "Cash with change, card, Venmo and Cash App. Refund all or part of a sale from its receipt." },
      { name: "Gift certificates", text: "In your own designs, sold at the counter or online." },
      { name: "Know your customers", text: "What they bought, what they're owed, and prices of their own." },
      { name: "Marketing that's done for you", text: "Posts, flyers and email specials in your colors, and a plan for the month." },
      { name: "Invoices for bigger orders", text: "Email a bill with a link to pay by card, and see who still owes you." },
      { name: "Books without the headache", text: "Profit and loss, sales tax and expenses, with bank statements sorted for you to check." },
    ],
    shots: [
      { file: "retail-quick-sale", alt: "The Quick sale screen on a phone, with a shop's products to tap.", caption: "Tap to ring it up" },
      { file: "retail-report", alt: "A shop's sales report on a phone.", caption: "What's selling" },
    ],
    note: "It doesn't count stock or run an online store with a cart.",
  },
  {
    template: "services", slug: "home-professional-services", title: "For home and professional services",
    lead: "Send the estimate, book the job, get paid.",
    intro: "For cleaners, lawn care, handypeople and contractors, consultants, coaches, photographers and freelancers.",
    features: [
      { name: "Estimates clients approve online", text: "Send a price with optional extras. They tap Approve and can pay a deposit by card. Then book the job or make the invoice in a tap." },
      { name: "Every job's address", text: "Several per client, with directions in one tap, and gate codes only you and the staff on that job can see." },
      { name: "Jobs on a schedule", text: "One-time or repeating, for you or a crew. Clients get an email when a job is booked or moved." },
      { name: "Invoices from your phone", text: "A line for each job, sent as a PDF by email with a link to pay by card." },
      { name: "Bills that repeat", text: "Weekly, every two weeks or monthly, sent on their own. Or one bill a month for every visit." },
      { name: "Get paid without chasing", text: "Overdue reminders go out for you, and one screen shows who owes what and for how long." },
      { name: "Mileage and receipts", text: "Log a trip and snap a receipt, ready for tax time." },
      { name: "Books and taxes", text: "Profit and loss, bills, bank statements, and an estimate of each quarter's taxes." },
      { name: "Hire help", text: "Paperwork for employees and contractors on their phone, and a time clock for hours." },
      { name: "Get found", text: "A business page, posts, flyers, and ads with a code that shows which ones brought work." },
    ],
    shots: [
      { file: "services-invoices", alt: "The invoices list on a phone, with what's paid and what's due.", caption: "Who has paid, and who hasn't" },
      { file: "services-schedule", alt: "A cleaning company's jobs for the day on a phone.", caption: "Today's jobs" },
    ],
  },
  {
    template: "software", slug: "software-companies", title: "For small software companies",
    lead: "See your subscriptions and keep your books in the same place.",
    intro: "For apps and online software sold by subscription through Stripe.",
    features: [
      { name: "Your numbers from Stripe", text: "Recurring income, paying customers, free trials and churn, for each of the last 12 months." },
      { name: "Every customer", text: "Their plan, price, what they've paid and any failed payment, with a search." },
      { name: "Failed cards", text: "See which payments didn't go through, so you can follow up." },
      { name: "Sales by state", text: "What you've sold in each state this year, to help you see where sales tax may matter." },
      { name: "Full books", text: "Income, expenses, bills, bank statements, and reports your accountant can open for free." },
      { name: "Invoices", text: "For custom work or yearly deals, with a link to pay by card." },
      { name: "Marketing", text: "A post planner, designs and email campaigns." },
    ],
    shots: [
      { file: "software-accounting", alt: "A software company's profit and loss report on a phone.", caption: "Profit and loss, any month" },
      { file: "software-invoices", alt: "The invoices list on a phone.", caption: "Invoices and what's due" },
    ],
    note: "It reads Stripe and never changes it: refunds and plan changes stay in Stripe.",
  },
];
