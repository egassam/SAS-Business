import { MENU_EXTRA_IDS, hiddenByMenuOff, type ModuleId } from "@sas/core";
import { useEffect, useState } from "react";
import { Link } from "react-router";
import { Field } from "../components/Field";
import { PageTitle } from "../components/PageTitle";
import { PoweredBy } from "../components/SasLogo";
import { useCurrentBusiness } from "../lib/business";
import { earlyListEnabled } from "../lib/earlyList";
import { mayUseEmergency } from "../lib/emergency";
import { useSession } from "../lib/session";

interface Item {
  to: string;
  label: string;
  hint: string;
}

const ITEMS: Item[] = [
  { to: "/team", label: "Team", hint: "Add a chiropractor, trainer, stylist or anyone else in one click." },
  { to: "/accounting", label: "Accounting and reports", hint: "Profit, expenses, sales tax and more: every report is one tap." },
  { to: "/retention", label: "Customer retention", hint: "Bring clients back, automatic emails, rewards, win-back emails and reviews." },
  { to: "/bring-back", label: "Bring clients back", hint: "Who's past their usual time and hasn't booked, with one tap to book, call or text." },
  { to: "/marketing", label: "Marketing", hint: "Design social posts, flyers and business cards with your logo and colors." },
  { to: "/estimates", label: "Estimates", hint: "Send a price for a job. The client approves it online and can pay a deposit." },
  { to: "/invoices", label: "Invoices", hint: "Bill a client or organization, send by email or print, and track who still owes you." },
  { to: "/services", label: "Services", hint: "What clients can book, how long it takes, and its price." },
  { to: "/payments", label: "Payments, packages and products", hint: "Venmo, Cash App, sales tax, packages and products you sell." },
  { to: "/memberships", label: "Memberships", hint: "Gym and studio memberships: plans, sign-ups with a waiver, dues, freezing, and checking members in." },
  { to: "/classes", label: "Group classes", hint: "A weekly class schedule with instructors and rooms, member and drop-in booking, waitlists and check-in." },
  { to: "/check-in", label: "Check in members", hint: "Scan a member's card or search their name. Shows if they can come in and counts the visit." },
  { to: "/levels", label: "Levels or belts", hint: "Your own list of belts or levels. Set each student's on their page." },
  { to: "/beauty", label: "Beauty form and patch tests", hint: "Your consent wording, and how long a patch test lasts before you're warned." },
  { to: "/lessons", label: "Lessons", hint: "Your students, attendance, notes and practice after each lesson, and make-ups owed." },
  { to: "/workouts", label: "Workouts", hint: "QR codes on machines, members' logged sets, broken machines and sore spots, and trainers' clients." },
  { to: "/gift-certificates", label: "Gift certificates", hint: "Sell, print, email and look up gift certificates." },
  { to: "/online-gifts", label: "Sell gift certificates online", hint: "Your own page where anyone can buy one and pay by card (Stripe)." },
  { to: "/surcharge", label: "Credit card surcharge", hint: "Add up to 3% to credit card payments from a start date, with the notices and a sign to print." },
  { to: "/packages", label: "Packages report", hint: "Sessions clients have left, and the prepaid balance you owe." },
  { to: "/online-booking", label: "Online booking", hint: "A page where clients book open times themselves." },
  { to: "/intake-settings", label: "Intake forms", hint: "Health history, consent and training forms: your wording and how links work." },
  { to: "/statement-settings", label: "Statements for insurance", hint: "Tax ID, NPI and license numbers on the statements clients make in the portal." },
  { to: "/email", label: "Email and reminders", hint: "Send appointment reminders from your own email." },
  { to: "/schedule/text-reminders", label: "Text reminders by hand", hint: "Tomorrow's clients, each with a reminder ready to send from your own phone. Free." },
  { to: "/schedule/waitlist", label: "Waitlist", hint: "Who's waiting for a time. Cancelled times are emailed to them, and the first to book gets it." },
  { to: "/rooms", label: "Rooms", hint: "Your treatment rooms, so two visits never share a room." },
  { to: "/availability", label: "Working hours and time off", hint: "When each person can be booked." },
  { to: "/calendar-sync", label: "Calendar sync", hint: "See appointments in Google, Apple or Outlook calendar, and block times from your own calendar." },
  { to: "/import", label: "Import", hint: "Bring over clients, appointments, services, gift certificates and more from your old program. Just choose the files." },
  { to: "/modules", label: "Modules", hint: "Turn tools on or off, sorted by kind of business." },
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
const HR = { to: "/hr", label: "HR", hint: "Send job offers. Onboard a new employee or 1099 contractor: tax forms, I-9, direct deposit, licenses and signed documents, then into payroll." };

/** For the accountant (bookkeeper), who approves tax tables but doesn't see payroll. */
const TAX_TABLES = { to: "/payroll/tax-tables", label: "Payroll tax tables", hint: "Look over and approve the tax tables the business's payroll uses." };

/** For a software company's owner and bookkeeper, when the tool is on. */
const SOFTWARE = { to: "/software", label: "Software subscriptions", hint: "Subscribers, recurring income, customer accounts and sales by state from your Stripe account." };

/** For owners and admins: the No SAS Business subscription. */
const PLAN = { to: "/plan", label: "Your plan", hint: "Your No SAS Business subscription: free trial, price, card and invoices." };

/** For owners and admins: the texting add-on (owner, 2026-12-24). */
const TEXTING = { to: "/texting", label: "Texting", hint: "Reminders by text from your business's own number: the price, asking for it, and this month's texts." };

/** For the No SAS Business admin only. */
const ADMIN = { to: "/admin", label: "No SAS Business admin", hint: "No SAS Business's own Stripe account, prices, and every business's plan." };

/** For the No SAS Business admin only: steps outside the app still to take. */
const PROBLEMS = { to: "/problem-reports", label: "Problem reports", hint: "What people using the app say went wrong, your answers, and a notice for every business." };
/** For everyone (it says so when it isn't on for them); owners and admins turn it on for people and fix hours (review idea 19). */
const INSURANCE = { to: "/insurance", label: "Insurance billing", hint: "Paper CMS-1500 claims checked before you send them, what insurers paid, and denied claims to follow up." };
const CLOCK = { to: "/time-clock", label: "Time clock", hint: "Clock in and out, breaks, and hours worked with overtime, for people paid by the hour." };
/** Everyone on a team can say what went wrong (review idea 20). */
const REPORT = { to: "/report-problem", label: "Report a problem", hint: "Tell No SAS Business what went wrong, and see the answers." };
const TODOS = { to: "/your-to-do", label: "Your to-do", hint: "Steps outside the app still waiting on you, each with a link and where it stands." };

/** For the owner: whether HIPAA applies (starts from the business type). */
const HIPAA = { to: "/hipaa", label: "HIPAA", hint: "Whether HIPAA applies to your business. It decides who sees the waitlist." };

/** For the owner: the agreement signed with No SAS Business (or to sign). */
const HIPAA_AGREEMENT = { to: "/hipaa-agreement", label: "HIPAA agreement", hint: "The Business Associate Agreement between your business and No SAS Business: sign it, or read and print it." };

/** For the owner: download all the business's data. */
const YOUR_DATA = { to: "/your-data", label: "Your data", hint: "Download everything your business has in the app, in one file." };

/** For the owner: the setup checklist. */
const GETTING_STARTED = { to: "/getting-started", label: "Getting started", hint: "The setup checklist: services, hours, email, online booking, cards, clients and team." };

/** For providers: open another provider's client when care can't wait (break-glass). */
const EMERGENCY = { to: "/emergency-access", label: "Emergency access", hint: "Open a client who isn't yours when their care can't wait, like covering for a colleague." };

/** Only on an install connected to the No SAS Business website, for the owner of No SAS Business's own business. */
const EARLY_LIST = { to: "/early-list", label: "Early list", hint: "People who joined the early list on your website." };

/**
 * The More menu in groups, each in ABC order, groups in ABC order too (owner, 2026-12-18: "organize the
 * menu better ... things together that belong together", "make sure the menu is in ABC order").
 * What only one kind of business uses sits under its own heading, named as on More, Modules (owner, 2026-12-24).
 * Every screen not listed here goes in "Your business".
 */
const GROUPS: Array<{ title: string; items: string[] }> = [
  { title: "Booking and schedule", items: ["/calendar-sync", "/email", "/online-booking", "/rooms", "/services", "/texting", "/schedule/text-reminders", "/schedule/waitlist", "/availability"] },
  { title: "Clients", items: ["/bring-back", "/retention"] },
  { title: "Gyms and studios", items: ["/check-in", "/classes", "/levels", "/memberships", "/workouts"] },
  { title: "Health care", items: ["/emergency-access", "/insurance", "/intake-settings", "/statement-settings"] },
  { title: "Lash, brow and waxing", items: ["/beauty"] },
  { title: "Marketing", items: ["/early-list", "/marketing"] },
  { title: "Money and reports", items: ["/accounting", "/payroll", "/payroll/tax-tables"] },
  { title: "Selling", items: ["/surcharge", "/estimates", "/gift-certificates", "/invoices", "/packages", "/payments", "/online-gifts"] },
  { title: "Software company", items: ["/software"] },
  { title: "Team and HR", items: ["/hr", "/team", "/time-clock"] },
  { title: "Tutoring and lessons", items: ["/lessons"] },
  { title: "You", items: ["/account", "/install", "/appearance", "/report-problem"] },
];
const OTHER_GROUP = "Your business";

/** Screens hidden when their tool is turned off in Modules (owner, 2026-12-18: "Hide them"). */
const NEEDS_MODULE: Record<string, ModuleId> = {
  "/calendar-sync": "scheduling",
  "/online-booking": "scheduling",
  "/rooms": "scheduling",
  "/schedule/waitlist": "scheduling",
  "/schedule/text-reminders": "scheduling",
  "/availability": "scheduling",
  "/marketing": "marketing",
  "/retention": "retention",
  "/bring-back": "retention",
  "/accounting": "accounting",
  "/invoices": "accounting",
  "/payments": "pos",
  "/gift-certificates": "pos",
  "/online-gifts": "pos",
  "/surcharge": "pos",
  "/packages": "pos",
  "/software": "software",
};

/** Shown only where HIPAA applies (More → HIPAA). */
const HEALTH_ONLY = new Set(["/intake-settings", "/statement-settings", "/emergency-access", "/insurance"]);

const abc = (a: string, b: string) => a.localeCompare(b, "en", { sensitivity: "base" });

/** Puts the items the person may see into the groups, each sorted, leaving out empty groups. */
export function groupMenu(items: Item[]): Array<{ title: string; items: Item[] }> {
  const groupOf = new Map<string, string>();
  for (const g of GROUPS) for (const to of g.items) groupOf.set(to, g.title);
  const byGroup = new Map<string, Item[]>();
  for (const i of items) {
    const title = groupOf.get(i.to) ?? OTHER_GROUP;
    byGroup.set(title, [...(byGroup.get(title) ?? []), i]);
  }
  return [...byGroup.entries()]
    .map(([title, list]) => ({ title, items: list.sort((a, b) => abc(a.label, b.label)) }))
    .sort((a, b) => abc(a.title, b.title));
}

const fold = (t: string) => t.toLowerCase().normalize("NFKD").replace(/[^a-z0-9 ]/g, "");

export function More() {
  const { business } = useCurrentBusiness();
  const { me } = useSession();
  const [early, setEarly] = useState(false);
  const [search, setSearch] = useState("");
  useEffect(() => {
    earlyListEnabled().then(setEarly);
  }, []);
  const perms = business?.permissions ?? [];
  const modules = business?.modules ?? [];
  const owner = perms.includes("business:manage");
  const plan = business?.plan?.status;
  // Payroll shows in the owner's own business and in the practice business (for testers, 2026-12-17).
  // No SAS Business's items show only in its own business (owner, 2026-12-18: "get my two different businesses
  // separated"); until that's made, in the never-billed one, where the admin page makes it.
  const platformHome = me?.platformBusinessId ? business?.id === me.platformBusinessId : plan === "comped";
  const payrollLinks = PAYROLL_LINKS_FOR_ALL || plan === "comped" || plan === "practice";
  const all: Item[] = [
    ...ITEMS,
    REPORT,
    CLOCK,
    ...(perms.includes("notes:write") ? [INSURANCE] : []),
    ...(payrollLinks && perms.includes("payroll:manage") ? [PAYROLL] : payrollLinks && perms.includes("payroll:taxes") ? [TAX_TABLES] : []),
    ...(perms.includes("payroll:manage") ? [HR] : []),
    ...(perms.includes("software:read") ? [SOFTWARE] : []),
    // Only in No SAS Business's own business (owner, 2026-12-18).
    ...(early && owner && platformHome ? [EARLY_LIST] : []),
    ...(owner ? [...(plan !== "comped" && plan !== "practice" ? [PLAN] : []), ...(plan === "practice" ? [] : [TEXTING]), HIPAA, ...(business?.agreement ? [HIPAA_AGREEMENT] : []), YOUR_DATA, ...(plan === "practice" || business?.platform ? [] : [GETTING_STARTED])] : []),
    ...(mayUseEmergency(business?.role, perms) ? [EMERGENCY] : []),
    ...(me?.platformAdmin && platformHome ? [ADMIN, PROBLEMS, TODOS] : []),
  ].filter((i) => {
    const needs = NEEDS_MODULE[i.to];
    if (needs && !modules.includes(needs)) return false;
    // A gym where HIPAA doesn't apply still has the wording its training clients agree to.
    if (i.to === "/intake-settings" && business && !business.menuOff.includes("training")) return true;
    // Parts turned off in Modules (ideas list, 2026-12-18).
    if (hiddenByMenuOff(i.to, business?.menuOff ?? MENU_EXTRA_IDS)) return false;
    // Health-only screens are left out where HIPAA doesn't apply (owner, 2026-12-18).
    if (business?.hipaa !== false || !HEALTH_ONLY.has(i.to)) return true;
    // A salon or gym that turned these on itself (they start off outside health care) still needs their settings.
    return business.healthcare === false && (i.to === "/intake-settings" || i.to === "/statement-settings");
  });
  const words = fold(search).split(/\s+/).filter(Boolean);
  const shown = words.length ? all.filter((i) => words.every((w) => fold(`${i.label} ${i.hint}`).includes(w))) : all;
  const groups = groupMenu(shown);
  return (
    <div className="stack">
      <PageTitle>More</PageTitle>
      <form role="search" onSubmit={(e) => e.preventDefault()}>
        <Field label="Search the menu" type="search" value={search} autoComplete="off" onChange={(e) => setSearch(e.target.value)} />
      </form>
      <p role="status" className={words.length ? "hint" : "visually-hidden"} style={{ margin: 0 }}>
        {words.length ? (shown.length === 0 ? "Nothing matches. Try another word." : `${shown.length} ${shown.length === 1 ? "match" : "matches"}.`) : ""}
      </p>
      {groups.map((g) => {
        const id = `more-${g.title.toLowerCase().replace(/[^a-z]+/g, "-")}`;
        return (
          <section key={g.title} aria-labelledby={id} className="stack" style={{ gap: "0.5rem" }}>
            <h2 id={id} style={{ margin: 0, fontSize: "1.05rem" }}>
              {g.title}
            </h2>
            <ul className="visit-list">
              {g.items.map((i) => (
                <li key={i.to}>
                  <Link className="card more-link" to={i.to}>
                    <strong>{i.label}</strong>
                    <span className="hint">{i.hint}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
      <PoweredBy />
    </div>
  );
}
