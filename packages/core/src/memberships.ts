import { addDays } from "./invoices.js";
import { formatCents } from "./pos.js";
import { toDay } from "./recurrence.js";

/**
 * Memberships (owner, 2026-12-11), for gyms and any business that sells ongoing access.
 *
 * The owner makes each plan: unlimited visits or a set number a month, billed monthly or yearly.
 * Everything that costs a member extra is off until the owner turns it on (the owner dislikes
 * sign-up fees): a sign-up fee, a minimum term with an early-cancel fee, extra household members
 * at a set price each, or a flat family plan that covers up to a number of people. A plan can
 * also give members a percent off at checkout, and can be taxed.
 *
 * Part 1: payments recorded by hand at checkout, with what is due and who is behind.
 * Part 2: automatic card billing (Stripe) and joining online.
 */

export const MEMBERSHIP_PERIODS = [
  { id: "month", label: "Monthly", per: "a month" },
  { id: "year", label: "Yearly", per: "a year" },
] as const;
export type MembershipPeriod = (typeof MEMBERSHIP_PERIODS)[number]["id"];

export const PLAN_ACCESS = [
  { id: "unlimited", label: "Unlimited visits" },
  { id: "visits", label: "A set number of visits a month" },
] as const;
export type MembershipAccess = (typeof PLAN_ACCESS)[number]["id"];

export const PLAN_FAMILY = [
  { id: "none", label: "One person" },
  { id: "addon", label: "Extra household members at a set price each" },
  { id: "flat", label: "A family plan: one price for up to a number of people" },
] as const;
export type PlanFamily = (typeof PLAN_FAMILY)[number]["id"];

/** The most people one membership can cover. */
export const MAX_HOUSEHOLD = 12;
export const MAX_MIN_TERM_MONTHS = 36;
export const MAX_GRACE_DAYS = 60;
export const PLAN_NAME_MAX = 80;
export const WAIVER_MAX = 20_000;

export interface PlanInput {
  name: string;
  access: MembershipAccess;
  /** For access "visits": how many visits each person gets each calendar month. */
  visitsPerMonth?: number | null;
  period: MembershipPeriod;
  priceCents: number;
  signupFeeCents: number;
  minTermMonths: number;
  earlyCancelFeeCents: number;
  discountPercent: number;
  family: PlanFamily;
  /** For family "addon": the price of each extra person, each billing period. */
  addonCents: number;
  /** For "addon" and "flat": the most people, the payer included. */
  maxPeople: number;
  taxable: boolean;
  /** Group classes (owner, 2026-12-11): not included, included, or included with each class using a visit. */
  classes?: "none" | "free" | "visit";
}

/** What is wrong with a plan, or null. */
export function validatePlan(p: PlanInput): string | null {
  if (!p.name.trim()) return "Name the plan.";
  if (p.name.trim().length > PLAN_NAME_MAX) return `Keep the plan's name to ${PLAN_NAME_MAX} characters.`;
  if (p.access === "visits" && (!p.visitsPerMonth || p.visitsPerMonth < 1 || p.visitsPerMonth > 100)) return "Enter how many visits a month, from 1 to 100.";
  if (p.priceCents < 0) return "Enter the price.";
  if (p.minTermMonths < 0 || p.minTermMonths > MAX_MIN_TERM_MONTHS) return `A minimum term can be up to ${MAX_MIN_TERM_MONTHS} months.`;
  if (p.earlyCancelFeeCents > 0 && p.minTermMonths === 0) return "An early-cancel fee needs a minimum term.";
  if (p.discountPercent < 0 || p.discountPercent > 100 || !Number.isInteger(p.discountPercent)) return "Enter a discount from 0 to 100 percent.";
  if (p.family !== "none" && (p.maxPeople < 2 || p.maxPeople > MAX_HOUSEHOLD)) return `Choose how many people it covers, from 2 to ${MAX_HOUSEHOLD}.`;
  if (p.family === "addon" && p.addonCents <= 0) return "Enter the price for each extra person.";
  return null;
}

/** How many people a plan covers at most. */
export const planMaxPeople = (p: Pick<PlanInput, "family" | "maxPeople">): number => (p.family === "none" ? 1 : p.maxPeople);

/** The price of one billing period for a household of `people` (the payer included). */
export function periodCents(p: { priceCents: number; family: PlanFamily; addonCents: number }, people: number): number {
  return p.family === "addon" ? p.priceCents + p.addonCents * Math.max(0, people - 1) : p.priceCents;
}

/** "Unlimited visits · $49.00 a month", "8 visits a month · $480.00 a year". */
export function describePlan(p: Pick<PlanInput, "access" | "visitsPerMonth" | "period" | "priceCents" | "family" | "addonCents" | "maxPeople">): string {
  const per = MEMBERSHIP_PERIODS.find((x) => x.id === p.period)!.per;
  const access = p.access === "unlimited" ? "Unlimited visits" : `${p.visitsPerMonth} visit${p.visitsPerMonth === 1 ? "" : "s"} a month`;
  const family =
    p.family === "flat" ? ` · covers up to ${p.maxPeople} people` : p.family === "addon" ? ` · ${formatCents(p.addonCents)} for each extra person, up to ${p.maxPeople} people` : "";
  return `${access} · ${formatCents(p.priceCents)} ${per}${family}`;
}

/** The terms a member agrees to for a plan, in plain words, listed above the waiver at sign-up. */
export function planTerms(p: PlanInput, people = 1): string[] {
  const per = MEMBERSHIP_PERIODS.find((x) => x.id === p.period)!.per;
  const out = [`${formatCents(periodCents(p, people))} ${per}${p.taxable ? ", plus sales tax" : ""}, due on the same date each ${p.period}.`];
  out.push(p.access === "unlimited" ? "Unlimited visits." : `${p.visitsPerMonth} visit${p.visitsPerMonth === 1 ? "" : "s"} a month for each person.`);
  if (p.classes === "free") out.push("Group classes included.");
  else if (p.classes === "visit") out.push(p.access === "unlimited" ? "Group classes included." : "Group classes included; each class uses one visit.");
  if (p.signupFeeCents > 0) out.push(`A one-time sign-up fee of ${formatCents(p.signupFeeCents)}.`);
  if (p.minTermMonths > 0) {
    out.push(
      `A minimum term of ${p.minTermMonths} month${p.minTermMonths === 1 ? "" : "s"}${p.earlyCancelFeeCents > 0 ? `; cancelling before it ends costs ${formatCents(p.earlyCancelFeeCents)}` : ""}.`,
    );
  } else out.push("No contract: cancel any time.");
  if (p.discountPercent > 0) out.push(`${p.discountPercent}% off services and products while the membership is active.`);
  return out;
}

// ---- Dates -----------------------------------------------------------------------------

/** `date` plus `n` months, kept on the same day of the month where it exists (Jan 31 + 1 month = Feb 28 or 29). */
export function addMonths(date: string, n: number): string {
  const y = +date.slice(0, 4);
  const m = +date.slice(5, 7) - 1 + n;
  const d = +date.slice(8, 10);
  const ty = y + Math.floor(m / 12);
  const tm = ((m % 12) + 12) % 12;
  const last = new Date(Date.UTC(ty, tm + 1, 0)).getUTCDate();
  return new Date(Date.UTC(ty, tm, Math.min(d, last))).toISOString().slice(0, 10);
}

export const daysBetween = (from: string, to: string): number => toDay(to) - toDay(from);

/**
 * The start of the billing period `index` (0 is the first) of a membership that started on `start`.
 * Always counted from the start date, so a membership that began on the 31st keeps billing on
 * the last day of short months and goes back to the 31st when it can.
 */
export function periodStart(start: string, period: MembershipPeriod, index: number): string {
  return addMonths(start, (period === "month" ? 1 : 12) * index);
}

/** The last day the minimum term covers, or null without one. */
export const minTermEnd = (start: string, months: number): string | null => (months > 0 ? addDays(addMonths(start, months), -1) : null);

/** Whether cancelling on `date` is before the minimum term is over. */
export const cancelsEarly = (termEnd: string | null, date: string): boolean => !!termEnd && date <= termEnd;

/** "2026-12" for the calendar month a date is in (visits are counted by calendar month). */
export const monthOf = (date: string): string => date.slice(0, 7);

// ---- Status ----------------------------------------------------------------------------

export type MemberStatus = "active" | "past_due" | "stopped" | "frozen" | "ended" | "not_started";

export const MEMBER_STATUS_LABEL: Record<MemberStatus, string> = {
  active: "Active",
  past_due: "Past due",
  stopped: "Past due: access stopped",
  frozen: "Frozen",
  ended: "Ended",
  not_started: "Starts later",
};

/**
 * Where a membership stands on `today`. A payment not made on its due date makes it past due;
 * access stops once it is more than `graceDays` days late (the owner chooses the days).
 */
export function memberStatus(m: {
  startDate: string;
  frozen: boolean;
  /** The last day of a cancelled membership, if it was cancelled. */
  endsOn: string | null;
  /** The earliest due date still unpaid (period and sign-up charges), if any. */
  oldestUnpaid: string | null;
  today: string;
  graceDays: number;
}): MemberStatus {
  if (m.endsOn && m.endsOn < m.today) return "ended";
  if (m.startDate > m.today) return "not_started";
  if (m.frozen) return "frozen";
  if (m.oldestUnpaid && m.oldestUnpaid < m.today) return daysBetween(m.oldestUnpaid, m.today) > m.graceDays ? "stopped" : "past_due";
  return "active";
}

/** Whether a member with this status may come in. */
export const mayEnter = (s: MemberStatus): boolean => s === "active" || s === "past_due";

/** Whether the member discount applies at checkout (only while active and paid up, or within the days the owner allows). */
export const getsDiscount = mayEnter;

// ---- Check-in codes --------------------------------------------------------------------

const CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";

/** A member's check-in code, like MBR-7K3M-Q9XD-2WPA, printed as a QR code on their card. */
export function newMemberCode(randomBytes: (n: number) => Uint8Array): string {
  const chars: string[] = [];
  while (chars.length < 12) {
    for (const b of randomBytes(16)) if (b < 248 && chars.length < 12) chars.push(CODE_ALPHABET[b % 31]!);
  }
  return `MBR-${chars.slice(0, 4).join("")}-${chars.slice(4, 8).join("")}-${chars.slice(8, 12).join("")}`;
}

/** What a scanner or a person typed ("mbr 7k3m q9xd 2wpa") in the stored form, or null. */
export function normalizeMemberCode(input: string): string | null {
  let t = input.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (t.startsWith("MBR")) t = t.slice(3);
  if (t.length !== 12 || [...t].some((c) => !CODE_ALPHABET.includes(c))) return null;
  return `MBR-${t.slice(0, 4)}-${t.slice(4, 8)}-${t.slice(8, 12)}`;
}

// ---- Waiver and terms ------------------------------------------------------------------

/**
 * A generic membership agreement, release of liability and terms, with the business's name in it.
 * Each business can use it as is, change it or replace it with its own (owner, 2026-12-11).
 * Laws differ by state: the business should have a lawyer look it over.
 */
export function defaultMembershipWaiver(business: string): string {
  const b = business.trim() || "the business";
  return [
    `MEMBERSHIP AGREEMENT AND RELEASE OF LIABILITY: ${b}`,
    `Please read this carefully. It affects your legal rights. "I" and "me" mean the member signing below and, if I sign for a household, each person on my membership. "${b}" includes its owners, staff, instructors and contractors.`,
    `1. Health and fitness. I confirm that I am in good enough health to exercise and take part in the activities, classes and equipment ${b} offers. I have had the chance to talk with a doctor before starting. I will stop and tell staff if I feel pain, faintness, shortness of breath or anything unusual. I will tell staff about any condition that could affect my safety.`,
    `2. Risks. I understand that exercise and the use of equipment, weights, machines, showers, locker rooms and other facilities carry risks, including strains, sprains, broken bones, heart problems and, rarely, serious injury or death. I choose to take part and I accept these risks.`,
    `3. Release. To the fullest extent the law allows, I release ${b} from any claim for injury, illness, death, or loss or damage to property arising from my membership or my use of the facilities, except where caused by ${b}'s gross negligence or willful misconduct.`,
    `4. Rules. I will follow posted rules and staff instructions, use equipment as it is meant to be used, wipe down equipment after use, and treat other members and staff with respect. ${b} may end my membership without a refund for serious or repeated breaking of the rules.`,
    `5. Personal belongings. ${b} is not responsible for lost, stolen or damaged belongings, including items left in lockers.`,
    `6. Check-in. My check-in card or code is for me only. I will not lend it or let others in with it.`,
    `7. Payments. I will pay the membership price on its due date each billing period, along with any fees shown in my plan's terms. If a payment is late, ${b} may stop my access until it is paid. Prices can change with at least 30 days' notice.`,
    `8. Freezing and cancelling. I may ask to freeze or cancel my membership as ${b} allows. If my plan has a minimum term, cancelling before it ends may cost the early-cancel fee shown in my plan's terms. Payments already made are not refunded unless the law requires it.`,
    `9. Minors. If I sign up a person under 18, I am their parent or legal guardian, I agree to these terms on their behalf, and I accept responsibility for their supervision and safety.`,
    `10. Photos. ${b} will not use my photo or name in advertising without asking me first.`,
    `11. The whole agreement. This agreement and my plan's terms are the whole agreement between me and ${b}. If any part cannot be enforced, the rest still applies.`,
    `By typing my name below, I confirm that I have read and understood this agreement, that I am signing it freely, and that I agree to it.`,
  ].join("\n\n");
}

// ---- Automatic card billing (part 2) -------------------------------------------------------

/** After a failed automatic charge it is tried again this many days after its due date (owner, 2026-12-11). */
export const RETRY_AFTER_DAYS = [1, 3, 7] as const;
/** The first try and the retries. */
export const MAX_AUTO_ATTEMPTS = RETRY_AFTER_DAYS.length + 1;

/** The day of the next try after `attempts` failed tries of a charge due on `dueDate`, or null when no tries are left. */
export function nextTryOn(dueDate: string, attempts: number, today: string): string | null {
  if (attempts >= MAX_AUTO_ATTEMPTS) return null;
  const planned = addDays(dueDate, RETRY_AFTER_DAYS[attempts - 1] ?? 1);
  const tomorrow = addDays(today, 1);
  return planned > tomorrow ? planned : tomorrow;
}

/** "Visa ending 4242". */
export function cardLabel(brand: string, last4: string): string {
  const names: Record<string, string> = { visa: "Visa", mastercard: "Mastercard", amex: "American Express", discover: "Discover", diners: "Diners Club", jcb: "JCB", unionpay: "UnionPay" };
  const b = names[brand.toLowerCase()] ?? "Card";
  return last4 ? `${b} ending ${last4}` : b;
}

/** The longest freeze a member can ask for. */
export const MAX_FREEZE_DAYS = 366;

/** What is wrong with a freeze a member asks for, or null. */
export function freezeRequestProblem(from: string, until: string, today: string): string | null {
  if (from < today) return "Choose today or a later start.";
  if (from > addDays(today, 366)) return "Choose a start within a year.";
  if (until <= from) return "Choose an end after the start.";
  if (daysBetween(from, until) > MAX_FREEZE_DAYS) return "A freeze can be up to a year.";
  return null;
}
