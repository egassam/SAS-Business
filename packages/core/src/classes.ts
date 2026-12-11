import { addDays } from "./invoices.js";
import { formatCents } from "./pos.js";
import { formatMinute, fromDay, occurrenceDays, toDay, type Schedule, type Weekday } from "./recurrence.js";

/**
 * Group classes (owner, 2026-12-11: "1 and 3"), for gyms: spin, yoga, boot camp and the like.
 *
 * Owner's answers:
 * - Members book from their member page; non-members ("drop-ins") book online and pay the class's
 *   drop-in price (by card when the business has Stripe connected, otherwise at the desk).
 * - Each membership plan says whether classes are included, and whether a class uses one of the
 *   plan's monthly visits.
 * - A full class takes a waitlist: when a spot opens, the next person gets it and is emailed.
 * - Members can't cancel within a set number of hours before class (staff still can, as a late cancel).
 * - A late cancel or a no-show costs a fee or uses up a visit, the owner's choice.
 * - The owner limits how far ahead and how many classes a member can have booked at once.
 * - Each class has an instructor from the team and a room; neither can be double-booked.
 * - Classes repeat weekly (set once, repeats forever); single dates can be cancelled or changed
 *   (a substitute instructor, another room or time).
 * - When the gym cancels a class, everyone booked is emailed, visits are given back and drop-ins
 *   who paid by card are refunded automatically.
 */

export const CLASS_NAME_MAX = 80;
export const CLASS_DESCRIPTION_MAX = 1000;
export const MAX_CLASS_CAPACITY = 500;
export const MAX_CANCEL_HOURS = 72;
export const MAX_CLASS_DAYS_AHEAD = 90;
export const MAX_CLASSES_BOOKED = 50;

/** How a membership plan treats classes. */
export const PLAN_CLASSES = [
  { id: "none", label: "Classes not included" },
  { id: "free", label: "Classes included (don't use a visit)" },
  { id: "visit", label: "Classes included; each class uses one visit" },
] as const;
export type PlanClasses = (typeof PLAN_CLASSES)[number]["id"];

/** What a late cancel or no-show costs a member. */
export const LATE_ACTIONS = [
  { id: "none", label: "Nothing" },
  { id: "fee", label: "A fee" },
  { id: "visit", label: "It uses up a visit" },
] as const;
export type LateAction = (typeof LATE_ACTIONS)[number]["id"];

export const WEEKDAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
export const WEEKDAY_LONG = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;

export interface ClassInput {
  name: string;
  description: string;
  weekdays: Weekday[];
  startMinute: number;
  durationMinutes: number;
  capacity: number;
  dropinCents: number;
  startsOn: string;
  endsOn: string | null;
}

/** What is wrong with a class, or null. */
export function validateClass(c: ClassInput): string | null {
  if (!c.name.trim()) return "Name the class.";
  if (c.name.trim().length > CLASS_NAME_MAX) return `Keep the name to ${CLASS_NAME_MAX} characters.`;
  if (c.description.length > CLASS_DESCRIPTION_MAX) return `Keep the description to ${CLASS_DESCRIPTION_MAX} characters.`;
  if (!c.weekdays.length) return "Choose at least one day of the week.";
  if (new Set(c.weekdays).size !== c.weekdays.length || c.weekdays.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) return "Choose the days again.";
  if (!Number.isInteger(c.startMinute) || c.startMinute < 0 || c.startMinute > 1439) return "Choose the start time.";
  if (!Number.isInteger(c.durationMinutes) || c.durationMinutes < 5 || c.durationMinutes > 720) return "A class can be 5 minutes to 12 hours long.";
  if (c.startMinute + c.durationMinutes > 24 * 60) return "A class has to end by midnight.";
  if (!Number.isInteger(c.capacity) || c.capacity < 1 || c.capacity > MAX_CLASS_CAPACITY) return `Choose how many people fit, from 1 to ${MAX_CLASS_CAPACITY}.`;
  if (!Number.isInteger(c.dropinCents) || c.dropinCents < 0) return "Enter the drop-in price (0 for free).";
  if (c.endsOn && c.endsOn < c.startsOn) return "Choose a last date after the first.";
  return null;
}

/** The class as a repeating schedule (for double-booking checks). `skip`: dates changed or cancelled. */
export function classSchedule(c: Pick<ClassInput, "weekdays" | "startMinute" | "durationMinutes" | "startsOn" | "endsOn">, skip: string[] = []): Schedule {
  return {
    startDate: c.startsOn,
    startMinute: c.startMinute,
    durationMinutes: c.durationMinutes,
    recurrence: { freq: "weekly", interval: 1, weekdays: [...c.weekdays].sort((a, b) => a - b), end: c.endsOn ? { type: "until", date: c.endsOn } : { type: "never" } },
    skipDates: skip,
  };
}

/** The class's dates from `from` to `to` (both included). */
export function classDates(c: Pick<ClassInput, "weekdays" | "startMinute" | "durationMinutes" | "startsOn" | "endsOn">, from: string, to: string): string[] {
  if (to < from) return [];
  return occurrenceDays(classSchedule(c), toDay(from), toDay(to) + 1).map(fromDay);
}

/** "Mon, Wed · 6:00 AM · 45 min". */
export function describeClassTime(c: Pick<ClassInput, "weekdays" | "startMinute" | "durationMinutes">): string {
  const days = [...c.weekdays].sort((a, b) => a - b).map((d) => WEEKDAY_SHORT[d]).join(", ");
  return `${days} · ${formatMinute(c.startMinute)} · ${c.durationMinutes} min`;
}

/** "Drop-in $15.00" or "Free drop-in". */
export const describeDropin = (cents: number): string => (cents > 0 ? `Drop-in ${formatCents(cents)}` : "Free drop-in");

/** Minutes from `now` (a date and minute in the business's time zone) until a class starts; negative once started. */
export function minutesUntil(classDate: string, startMinute: number, now: { date: string; minute: number }): number {
  return (toDay(classDate) - toDay(now.date)) * 1440 + startMinute - now.minute;
}

/** Whether it is too late for a member to cancel themselves (within the owner's hours before class). */
export function pastCancelCutoff(classDate: string, startMinute: number, now: { date: string; minute: number }, cutoffHours: number): boolean {
  return minutesUntil(classDate, startMinute, now) < cutoffHours * 60;
}

export interface ClassRules {
  daysAhead: number;
  /** The most classes a member can have booked at once (0: no limit). */
  maxBooked: number;
}

/**
 * Why a member can't book a class, or null. `visitsLeft`: for plans whose classes use a visit and
 * that have a set number a month, visits left in the class's month after their other bookings
 * (null: no limit).
 */
export function memberBookingProblem(o: {
  planClasses: PlanClasses;
  mayEnter: boolean;
  classDate: string;
  startMinute: number;
  now: { date: string; minute: number };
  rules: ClassRules;
  upcomingBooked: number;
  visitsLeft: number | null;
}): string | null {
  if (o.planClasses === "none") return "Classes aren't part of this membership. You can book as a drop-in.";
  if (!o.mayEnter) return "This membership can't book classes right now. Please check with the front desk.";
  if (minutesUntil(o.classDate, o.startMinute, o.now) <= 0) return "This class has already started.";
  if (toDay(o.classDate) > toDay(o.now.date) + o.rules.daysAhead) return `Classes can be booked up to ${o.rules.daysAhead} day${o.rules.daysAhead === 1 ? "" : "s"} ahead.`;
  if (o.rules.maxBooked > 0 && o.upcomingBooked >= o.rules.maxBooked)
    return `You can have up to ${o.rules.maxBooked} class${o.rules.maxBooked === 1 ? "" : "es"} booked at a time. Cancel one or wait until after your next class.`;
  if (o.visitsLeft !== null && o.visitsLeft <= 0) return "All of this month's visits are used or booked.";
  return null;
}

/** Spots left in a class (never below 0). */
export const spotsLeft = (capacity: number, booked: number): number => Math.max(0, capacity - booked);

// ---- Member reports ---------------------------------------------------------------------

/** A member counts as at risk after this many days without a visit (owner can choose 7 to 90). */
export const AT_RISK_DEFAULT_DAYS = 14;
export const AT_RISK_DAY_CHOICES = [7, 14, 21, 30, 45, 60, 90] as const;

/** The first day of each of the last `n` calendar months, oldest first, ending with `today`'s month. */
export function lastMonths(today: string, n: number): string[] {
  const y = +today.slice(0, 4);
  const m = +today.slice(5, 7) - 1;
  const out: string[] = [];
  for (let i = n - 1; i >= 0; i--) {
    const t = y * 12 + m - i;
    out.push(`${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, "0")}-01`);
  }
  return out;
}

/** The last day of the month that `firstOfMonth` starts. */
export function monthEnd(firstOfMonth: string): string {
  const y = +firstOfMonth.slice(0, 4);
  const m = +firstOfMonth.slice(5, 7);
  return addDays(`${m === 12 ? y + 1 : y}-${String(m === 12 ? 1 : m + 1).padStart(2, "0")}-01`, -1);
}

/** "December 2026". */
export function monthLabel(firstOfMonth: string): string {
  const names = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  return `${names[+firstOfMonth.slice(5, 7) - 1]} ${firstOfMonth.slice(0, 4)}`;
}

/** A 7 × 24 grid of counts (Sunday first, midnight first) from visits given as weekday and hour. */
export function busyGrid(visits: Array<{ weekday: number; hour: number }>): number[][] {
  const grid = Array.from({ length: 7 }, () => Array<number>(24).fill(0));
  for (const v of visits) if (v.weekday >= 0 && v.weekday < 7 && v.hour >= 0 && v.hour < 24) grid[v.weekday]![v.hour]!++;
  return grid;
}

/** "6 AM", "12 PM". */
export function hourLabel(hour: number): string {
  const h = hour % 12 === 0 ? 12 : hour % 12;
  return `${h} ${hour < 12 ? "AM" : "PM"}`;
}

/** A percent of a whole, rounded, or 0 when there is no whole. */
export const percentOf = (part: number, whole: number): number => (whole > 0 ? Math.round((part / whole) * 100) : 0);

/** One CSV cell: quoted when needed, and never starting a formula (=, +, -, @) in a spreadsheet. */
export function csvCell(v: string | number | null | undefined): string {
  let s = v === null || v === undefined ? "" : String(v);
  if (typeof v === "string" && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** A CSV file (with a header row), lines ending in CRLF as spreadsheets expect. */
export function toCsv(header: string[], rows: Array<Array<string | number | null | undefined>>): string {
  return [header, ...rows].map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}
