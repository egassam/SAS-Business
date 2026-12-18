import { useEffect, useState } from "react";
import { Link } from "react-router";
import { PageTitle } from "../components/PageTitle";
import { PoweredBy } from "../components/SasLogo";
import { useCurrentBusiness } from "../lib/business";
import { earlyListEnabled } from "../lib/earlyList";
import { mayUseEmergency } from "../lib/emergency";
import { useSession } from "../lib/session";

const ITEMS = [
  { to: "/team", label: "Team", hint: "Add a chiropractor, trainer, stylist or anyone else in one click." },
  { to: "/accounting", label: "Accounting and reports", hint: "Profit, expenses, sales tax and more: every report is one tap." },
  { to: "/retention", label: "Customer retention", hint: "Bring clients back, automatic emails, rewards, win-back emails and reviews." },
  { to: "/bring-back", label: "Bring clients back", hint: "Who's past their usual time and hasn't booked, with one tap to book, call or text." },
  { to: "/marketing", label: "Marketing", hint: "Design social posts, flyers and business cards with your logo and colors." },
  { to: "/invoices", label: "Invoices", hint: "Bill a client or organization, send by email or print, and track who still owes you." },
  { to: "/services", label: "Services", hint: "What clients can book, how long it takes, and its price." },
  { to: "/payments", label: "Payments, packages and products", hint: "Venmo, Cash App, sales tax, packages and products you sell." },
  { to: "/memberships", label: "Memberships", hint: "Gym and studio memberships: plans, sign-ups with a waiver, dues, freezing, and checking members in." },
  { to: "/classes", label: "Group classes", hint: "A weekly class schedule with instructors and rooms, member and drop-in booking, waitlists and check-in." },
  { to: "/check-in", label: "Check in members", hint: "Scan a member's card or search their name. Shows if they can come in and counts the visit." },
  { to: "/gift-certificates", label: "Gift certificates", hint: "Sell, print, email and look up gift certificates." },
  { to: "/online-gifts", label: "Sell gift certificates online", hint: "Your own page where anyone can buy one and pay by card (Stripe)." },
  { to: "/surcharge", label: "Credit card surcharge", hint: "Add up to 3% to credit card payments from a start date, with the notices and a sign to print." },
  { to: "/packages", label: "Packages report", hint: "Sessions clients have left, and the prepaid balance you owe." },
  { to: "/online-booking", label: "Online booking", hint: "A page where clients book open times themselves." },
  { to: "/intake-settings", label: "Intake forms", hint: "Health history and consent: your consent wording and how links work." },
  { to: "/statement-settings", label: "Statements for insurance", hint: "Tax ID, NPI and license numbers on the statements clients make in the portal." },
  { to: "/email", label: "Email and reminders", hint: "Send appointment reminders from your own email." },
  { to: "/schedule/waitlist", label: "Waitlist", hint: "Who's waiting for a time. Cancelled times are emailed to them, and the first to book gets it." },
  { to: "/rooms", label: "Rooms", hint: "Your treatment rooms, so two visits never share a room." },
  { to: "/availability", label: "Working hours and time off", hint: "When each person can be booked." },
  { to: "/calendar-sync", label: "Calendar sync", hint: "See appointments in Google, Apple or Outlook calendar, and block times from your own calendar." },
  { to: "/import", label: "Import", hint: "Bring over clients, appointments, services, gift certificates and more from your old program. Just choose the files." },
  { to: "/modules", label: "Modules", hint: "Turn tools on or off." },
  { to: "/branding", label: "Branding", hint: "Your logo, name, color and state." },
  { to: "/activity", label: "Activity log", hint: "Who did what, and when." },
  { to: "/appearance", label: "Light or dark", hint: "Light, dark, or match your phone. Each person chooses on their own phone." },
  { to: "/install", label: "Install on your phone", hint: "Put No SAS Business on your home screen, like an app." },
  { to: "/account", label: "Account and security", hint: "Your profile and two-step sign-in." },
];

/**
 * Payroll is hidden from the menus until an expert has looked it over (owner, 2026-12-08: "I want to
 * wait until I get an expert to help with it"), except in the owner's own business, the one that's never
 * billed (owner, 2026-12-16: "turn on payroll just in my app? I have an expert that will look it over").
 * The screens and saved data are kept for every business; set this to true to bring the links back for all.
 */
const PAYROLL_LINKS_FOR_ALL = false;

const PAYROLL = { to: "/payroll", label: "Payroll", hint: "Pay employees and contractors, with federal taxes worked out and pay stubs." };

/** HR, for the owner, in every business (owner, 2026-12-18): new-hire packets for employees and 1099 contractors. */
const HR = { to: "/hr", label: "HR", hint: "Onboard a new employee or 1099 contractor: tax forms, I-9, direct deposit, licenses and signed documents, then into payroll." };

/** For the accountant (bookkeeper), who approves tax tables but doesn't see payroll. */
const TAX_TABLES = { to: "/payroll/tax-tables", label: "Payroll tax tables", hint: "Look over and approve the tax tables the business's payroll uses." };

/** For a software company's owner and bookkeeper, when the tool is on. */
const SOFTWARE = { to: "/software", label: "Software subscriptions", hint: "Subscribers, recurring income, customer accounts and sales by state from your Stripe account." };

/** For owners and admins: the No SAS Business subscription. */
const PLAN = { to: "/plan", label: "Your plan", hint: "Your No SAS Business subscription: free trial, price, card and invoices." };

/** For the No SAS Business admin only. */
const ADMIN = { to: "/admin", label: "No SAS Business admin", hint: "No SAS Business's own Stripe account, prices, and every business's plan." };

/** For the owner: whether HIPAA applies (starts from the business type). */
const HIPAA = { to: "/hipaa", label: "HIPAA", hint: "Whether HIPAA applies to your business. It decides who sees the waitlist." };

/** For the owner: download all the business's data. */
const YOUR_DATA = { to: "/your-data", label: "Your data", hint: "Download everything your business has in the app, in one file." };

/** For providers: open another provider's client when care can't wait (break-glass). */
const EMERGENCY = { to: "/emergency-access", label: "Emergency access", hint: "Open a client who isn't yours when their care can't wait, like covering for a colleague." };

/** Only on an install connected to the No SAS Business website, for the owner. */
const EARLY_LIST = { to: "/early-list", label: "Early list", hint: "People who joined the early list on your website." };

export function More() {
  const { business } = useCurrentBusiness();
  const { me } = useSession();
  const [early, setEarly] = useState(false);
  useEffect(() => {
    earlyListEnabled().then(setEarly);
  }, []);
  const perms = business?.permissions ?? [];
  // Payroll shows in the owner's own business and in the practice business (for testers, 2026-12-17).
  const payrollLinks = PAYROLL_LINKS_FOR_ALL || business?.plan?.status === "comped" || business?.plan?.status === "practice";
  const base = !payrollLinks ? ITEMS : perms.includes("payroll:manage") ? [...ITEMS.slice(0, 2), PAYROLL, ...ITEMS.slice(2)] : perms.includes("payroll:taxes") ? [...ITEMS.slice(0, 2), TAX_TABLES, ...ITEMS.slice(2)] : ITEMS;
  const owner = perms.includes("business:manage");
  const withHr = perms.includes("payroll:manage") ? [...base.slice(0, 1), HR, ...base.slice(1)] : base;
  const withSoftware = perms.includes("software:read") && business?.modules.includes("software") ? [SOFTWARE, ...withHr] : withHr;
  const withEarly = early && owner ? [...withSoftware.slice(0, 4), EARLY_LIST, ...withSoftware.slice(4)] : withSoftware;
  // Your data goes just before Account and security (the last item).
  const withData = owner ? [...withEarly.slice(0, -1), ...(business?.plan?.status !== "comped" && business?.plan?.status !== "practice" ? [PLAN] : []), HIPAA, YOUR_DATA, ...withEarly.slice(-1)] : withEarly;
  // Emergency access goes just before Activity log.
  const activity = withData.findIndex((i) => i.to === "/activity");
  const withEmergency = mayUseEmergency(business?.role, perms) && activity >= 0 ? [...withData.slice(0, activity), EMERGENCY, ...withData.slice(activity)] : withData;
  const items = me?.platformAdmin ? [...withEmergency, ADMIN] : withEmergency;
  return (
    <div className="stack">
      <PageTitle>More</PageTitle>
      <ul className="visit-list">
        {items.map((i) => (
          <li key={i.to}>
            <Link className="card more-link" to={i.to}>
              <strong>{i.label}</strong>
              <span className="hint">{i.hint}</span>
            </Link>
          </li>
        ))}
      </ul>
      <PoweredBy />
    </div>
  );
}
