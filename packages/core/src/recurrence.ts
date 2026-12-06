/**
 * Repeating appointments that never run out.
 *
 * A repeating appointment is stored as a RULE ("every 2 weeks on Tuesday at
 * 10:00 for 60 minutes, never ends"), not as a list of copies. Occurrences are
 * computed for whatever dates are being looked at, so a series with no end
 * keeps producing appointments forever: nothing is pre-generated, so nothing
 * runs out.
 *
 * Double-booking checks cover ALL future dates, not a window. Daily, weekly and
 * monthly patterns are periodic: the Gregorian calendar repeats exactly every
 * 400 years (146,097 days, which is a whole number of weeks), and a pattern that
 * repeats every N weeks repeats every 7N days. Two never-ending series therefore
 * repeat together every lcm(their periods) days, so checking one such period
 * proves whether they can EVER collide. Series that end are checked up to the
 * end. See findConflicts().
 *
 * Times are wall-clock times in the business's own time zone: a date
 * (YYYY-MM-DD) plus minutes after midnight. 10:00 stays 10:00 across daylight
 * saving changes, which is what people expect from a weekly appointment.
 */

export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6; // 0 = Sunday

export type RepeatEnd =
  | { type: "never" }
  | { type: "until"; date: string }
  | { type: "count"; count: number };

export interface Recurrence {
  freq: "daily" | "weekly" | "monthly";
  /** daily: 1. weekly: 1–8 (every N weeks). monthly: 1, 2, 3, 4, 6 or 12 (every N months). */
  interval: number;
  /** weekly only: the days of the week. */
  weekdays?: Weekday[];
  /** monthly only: same date (e.g. the 15th) or same weekday (e.g. 2nd Tuesday, last Friday). */
  monthlyBy?: "dayOfMonth" | "weekdayOfMonth";
  end: RepeatEnd;
}

export interface Schedule {
  startDate: string;
  startMinute: number;
  durationMinutes: number;
  recurrence: Recurrence | null;
  /** Dates of single occurrences that were cancelled or moved (moved ones are booked as their own appointment). */
  skipDates?: string[];
}

export const WEEKLY_INTERVALS = [1, 2, 3, 4, 5, 6, 7, 8] as const;
export const MONTHLY_INTERVALS = [1, 2, 3, 4, 6, 12] as const;
export const MAX_DURATION_MINUTES = 12 * 60;
export const MAX_COUNT = 5000;
export const MAX_UNTIL_YEARS = 100;
const DAYS_IN_400_YEARS = 146097;
const MINUTES_PER_DAY = 1440;

// ---- Day arithmetic (days since 1970-01-01, no time zones involved) --------

export function toDay(date: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) throw new Error(`Invalid date: ${date}`);
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const ms = Date.UTC(y, mo - 1, d);
  const check = new Date(ms);
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== mo - 1 || check.getUTCDate() !== d) throw new Error(`Invalid date: ${date}`);
  return Math.round(ms / 86400000);
}

export function fromDay(day: number): string {
  return new Date(day * 86400000).toISOString().slice(0, 10);
}

export function weekdayOf(day: number): Weekday {
  return ((((day + 4) % 7) + 7) % 7) as Weekday; // 1970-01-01 was a Thursday
}

function ymd(day: number): { y: number; m: number; d: number } {
  const dt = new Date(day * 86400000);
  return { y: dt.getUTCFullYear(), m: dt.getUTCMonth(), d: dt.getUTCDate() };
}

function dayFromYmd(y: number, m: number, d: number): number {
  return Math.round(Date.UTC(y, m, d) / 86400000);
}

function daysInMonth(y: number, m: number): number {
  return new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
}

function gcd(a: number, b: number): number {
  while (b) [a, b] = [b, a % b];
  return a;
}

function lcm(a: number, b: number): number {
  return (a / gcd(a, b)) * b;
}

// ---- Validation -------------------------------------------------------------

/** Returns a plain-language problem, or null when the schedule is valid. */
export function validateSchedule(s: Schedule): string | null {
  let start: number;
  try {
    start = toDay(s.startDate);
  } catch {
    return "Choose a valid date.";
  }
  if (!Number.isInteger(s.startMinute) || s.startMinute < 0 || s.startMinute >= MINUTES_PER_DAY) return "Choose a valid start time.";
  if (!Number.isInteger(s.durationMinutes) || s.durationMinutes < 5 || s.durationMinutes > MAX_DURATION_MINUTES) {
    return "Length must be between 5 minutes and 12 hours.";
  }
  const r = s.recurrence;
  if (!r) return null;
  if (r.freq === "daily" && r.interval !== 1) return "Daily appointments repeat every day.";
  if (r.freq === "weekly") {
    if (!(WEEKLY_INTERVALS as readonly number[]).includes(r.interval)) return "Weekly appointments can repeat every 1 to 8 weeks.";
    if (!r.weekdays?.length || r.weekdays.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) return "Choose at least one day of the week.";
  }
  if (r.freq === "monthly") {
    if (!(MONTHLY_INTERVALS as readonly number[]).includes(r.interval)) return "Monthly appointments can repeat every 1, 2, 3, 4, 6 or 12 months.";
    if (r.monthlyBy !== "dayOfMonth" && r.monthlyBy !== "weekdayOfMonth") return "Choose how the monthly appointment repeats.";
  }
  if (r.end.type === "until") {
    let until: number;
    try {
      until = toDay(r.end.date);
    } catch {
      return "Choose a valid end date.";
    }
    if (until < start) return "The end date must be on or after the first appointment.";
    if (until > start + MAX_UNTIL_YEARS * 366) return `Choose an end date within ${MAX_UNTIL_YEARS} years, or "never".`;
  }
  if (r.end.type === "count" && (!Number.isInteger(r.end.count) || r.end.count < 1 || r.end.count > MAX_COUNT)) {
    return `Choose between 1 and ${MAX_COUNT} appointments, or "never".`;
  }
  return null;
}

// ---- Occurrences ------------------------------------------------------------

/** The date of the monthly occurrence in a given month (null if none). */
function monthlyDay(startDay: number, by: Recurrence["monthlyBy"], y: number, m: number): number {
  const s = ymd(startDay);
  const dim = daysInMonth(y, m);
  if (by === "dayOfMonth") {
    // A series on the 31st falls on the last day of shorter months, so it is never silently skipped.
    return dayFromYmd(y, m, Math.min(s.d, dim));
  }
  const weekday = weekdayOf(startDay);
  const nth = Math.ceil(s.d / 7); // 1..5; 5 means "last"
  if (nth >= 5) {
    const last = dayFromYmd(y, m, dim);
    return last - ((weekdayOf(last) - weekday + 7) % 7);
  }
  const first = dayFromYmd(y, m, 1);
  return first + ((weekday - weekdayOf(first) + 7) % 7) + (nth - 1) * 7;
}

/** Occurrence start days in order, from `fromDay` on, ignoring ends and skips. Never stops by itself. */
function* rawOccurrences(s: Schedule, fromDay: number): Generator<number> {
  const start = toDay(s.startDate);
  const from = Math.max(fromDay, start);
  const r = s.recurrence;
  if (!r) {
    if (start >= fromDay) yield start;
    return;
  }
  if (r.freq === "daily") {
    for (let d = from; ; d++) yield d;
  }
  if (r.freq === "weekly") {
    const days = [...new Set(r.weekdays)].sort((a, b) => a - b);
    const anchor = start - weekdayOf(start); // Sunday of the first week
    let week = Math.floor((from - anchor) / 7);
    week -= week % r.interval;
    for (; ; week += r.interval) {
      for (const wd of days) {
        const d = anchor + week * 7 + wd;
        if (d >= from) yield d;
      }
    }
  }
  // monthly
  const s0 = ymd(start);
  const f = ymd(from);
  let k = (f.y - s0.y) * 12 + (f.m - s0.m) - 1;
  k = Math.max(0, k - (k % r.interval));
  for (; ; k += r.interval) {
    const total = s0.m + k;
    const d = monthlyDay(start, r.monthlyBy, s0.y + Math.floor(total / 12), total % 12);
    if (d >= from) yield d;
  }
}

/** The last occurrence day, or null if the series never ends. */
export function lastDay(s: Schedule): number | null {
  const r = s.recurrence;
  if (!r) return toDay(s.startDate);
  if (r.end.type === "never") return null;
  if (r.end.type === "until") {
    const until = toDay(r.end.date);
    let last = toDay(s.startDate);
    for (const d of rawOccurrences(s, toDay(s.startDate))) {
      if (d > until) break;
      last = d;
    }
    return last;
  }
  let n = 0;
  for (const d of rawOccurrences(s, toDay(s.startDate))) {
    if (++n === r.end.count) return d;
  }
  return null; // unreachable
}

/** Occurrence start days in [fromDay, toDay), honoring the end and skipped dates. */
export function occurrenceDays(s: Schedule, fromDay: number, toDayExclusive: number, options: { includeSkipped?: boolean } = {}): number[] {
  const out: number[] = [];
  const end = lastDay(s);
  const stop = end === null ? toDayExclusive : Math.min(toDayExclusive, end + 1);
  const skip = options.includeSkipped ? new Set<number>() : new Set((s.skipDates ?? []).map(toDay));
  for (const d of rawOccurrences(s, fromDay)) {
    if (d >= stop) break;
    if (!skip.has(d)) out.push(d);
  }
  return out;
}

/** Convenience: occurrences as dates (YYYY-MM-DD) between two dates (inclusive). */
export function occurrencesBetween(s: Schedule, fromDate: string, toDateInclusive: string): string[] {
  return occurrenceDays(s, toDay(fromDate), toDay(toDateInclusive) + 1).map(fromDay);
}

// ---- Conflicts --------------------------------------------------------------

/** Days after which the schedule's pattern repeats exactly. */
export function periodDays(s: Schedule): number {
  const r = s.recurrence;
  if (!r || r.freq === "daily") return 1;
  if (r.freq === "weekly") return 7 * r.interval;
  // Monthly intervals all divide 4800 months (400 years), whose length is exactly 146,097 days.
  return DAYS_IN_400_YEARS;
}

export interface Conflict {
  /** The date of the occurrence in schedule A that collides. */
  date: string;
  /** The date of the colliding occurrence in schedule B (can differ when one crosses midnight). */
  otherDate: string;
}

function intervals(s: Schedule, from: number, to: number, includeSkipped: boolean): Array<[number, number, number]> {
  return occurrenceDays(s, from, to, { includeSkipped }).map((d) => {
    const start = d * MINUTES_PER_DAY + s.startMinute;
    return [start, start + s.durationMinutes, d];
  });
}

function collide(a: Array<[number, number, number]>, b: Array<[number, number, number]>, limit: number): Conflict[] {
  const found: Conflict[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length && found.length < limit) {
    const [as, ae, ad] = a[i]!;
    const [bs, be, bd] = b[j]!;
    if (as < be && bs < ae) found.push({ date: fromDay(ad), otherDate: fromDay(bd) });
    if (ae <= be) i++;
    else j++;
  }
  return found;
}

/**
 * Finds when two schedules overlap, considering ALL future dates.
 * Returns up to `limit` conflicts in date order; an empty array means they can never collide.
 */
export function findConflicts(a: Schedule, b: Schedule, limit = 5): Conflict[] {
  const startA = toDay(a.startDate);
  const startB = toDay(b.startDate);
  const from = Math.max(startA, startB) - 1; // an earlier occurrence may run past midnight
  const endA = lastDay(a);
  const endB = lastDay(b);

  if (endA !== null || endB !== null) {
    // At least one ends: check every date up to the earliest end.
    const until = Math.min(endA ?? Infinity, endB ?? Infinity) + 2;
    if (until <= from) return [];
    return collide(intervals(a, from, until, false), intervals(b, from, until, false), limit);
  }

  // Both repeat forever. The pair repeats every lcm(periods) days, so one full
  // period (plus a day for midnight crossings) contains every way they can meet.
  const span = lcm(periodDays(a), periodDays(b)) + 2;
  const pattern = collide(intervals(a, from, from + span, true), intervals(b, from, from + span, true), 1);
  if (pattern.length === 0) return [];

  // They meet, and keep meeting every `span` days forever. Report real dates,
  // skipping occurrences that were cancelled (there are finitely many of those).
  const skips = (a.skipDates?.length ?? 0) + (b.skipDates?.length ?? 0);
  for (let cycle = 0; cycle <= skips; cycle++) {
    const lo = from + cycle * span;
    const real = collide(intervals(a, lo, lo + span, false), intervals(b, lo, lo + span, false), limit);
    if (real.length) return real;
  }
  return pattern; // not reached: finitely many skips cannot cover every cycle
}

/**
 * Every date of schedule A that collides with schedule B, so a repeating booking
 * can skip just those dates. When both repeat forever and meet, they keep meeting
 * forever: no list of dates can skip that, so `forever` is true and `dates` holds
 * only the first few. Otherwise `dates` is complete, unless there are more than
 * `max` (then `tooMany` is true).
 */
export function conflictDates(a: Schedule, b: Schedule, max = 1000): { dates: string[]; forever: boolean; tooMany: boolean } {
  if (lastDay(a) === null && lastDay(b) === null) {
    const first = findConflicts(a, b, 3);
    return { dates: first.map((c) => c.date), forever: first.length > 0, tooMany: false };
  }
  const found = findConflicts(a, b, max + 1);
  return { dates: [...new Set(found.slice(0, max).map((c) => c.date))], forever: false, tooMany: found.length > max };
}

// ---- Words ------------------------------------------------------------------

const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const ORDINALS = ["first", "second", "third", "fourth", "last"];

export function formatMinute(minute: number): string {
  const h = Math.floor(minute / 60);
  const m = minute % 60;
  const suffix = h < 12 ? "AM" : "PM";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${String(m).padStart(2, "0")} ${suffix}`;
}

function list(items: string[]): string {
  if (items.length <= 1) return items.join("");
  return `${items.slice(0, -1).join(", ")} and ${items[items.length - 1]}`;
}

/** Plain-language summary, e.g. "Every 2 weeks on Tuesday at 10:00 AM, forever". */
export function describeSchedule(s: Schedule): string {
  const time = formatMinute(s.startMinute);
  const r = s.recurrence;
  if (!r) return `Once on ${s.startDate} at ${time}`;
  let pattern: string;
  if (r.freq === "daily") pattern = "Every day";
  else if (r.freq === "weekly") {
    const days = list([...new Set(r.weekdays)].sort((x, y) => x - y).map((d) => DAY_NAMES[d]!));
    pattern = `${r.interval === 1 ? "Every week" : `Every ${r.interval} weeks`} on ${days}`;
  } else {
    const start = toDay(s.startDate);
    const { d } = ymd(start);
    const every = r.interval === 1 ? "Every month" : r.interval === 12 ? "Every year" : `Every ${r.interval} months`;
    pattern =
      r.monthlyBy === "dayOfMonth"
        ? `${every} on day ${d}${d > 28 ? " (or the month's last day)" : ""}`
        : `${every} on the ${ORDINALS[Math.min(Math.ceil(d / 7), 5) - 1]} ${DAY_NAMES[weekdayOf(start)]}`;
  }
  const end =
    r.end.type === "never" ? "forever" : r.end.type === "until" ? `until ${r.end.date}` : `for ${r.end.count} appointment${r.end.count === 1 ? "" : "s"}`;
  return `${pattern} at ${time}, ${end}`;
}
