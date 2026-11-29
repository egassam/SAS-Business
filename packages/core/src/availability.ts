import { lastDay, occurrenceDays, toDay, weekdayOf, type Schedule, type Weekday } from "./recurrence.js";

/**
 * Working hours. A staff member with no hours set can be booked any time; once
 * hours are set, every visit (including every future visit of a repeating
 * series) must fit inside them.
 */
export interface HoursRange {
  weekday: Weekday;
  startMinute: number;
  endMinute: number;
}

const ALL_DAYS: Weekday[] = [0, 1, 2, 3, 4, 5, 6];

/** Every weekday the schedule can ever land on. */
export function weekdaysOf(s: Schedule): Weekday[] {
  const r = s.recurrence;
  if (!r) return [weekdayOf(toDay(s.startDate))];
  const end = lastDay(s);
  if (end !== null) {
    // Ends: look at the real visits (stops as soon as all seven days are seen).
    const seen = new Set<Weekday>();
    for (const d of occurrenceDays(s, toDay(s.startDate), end + 1, { includeSkipped: true })) {
      seen.add(weekdayOf(d));
      if (seen.size === 7) break;
    }
    return [...seen].sort();
  }
  if (r.freq === "daily") return ALL_DAYS;
  if (r.freq === "weekly") return [...new Set(r.weekdays ?? [])].sort() as Weekday[];
  // Monthly by weekday keeps its weekday; monthly by date lands on every weekday over the years.
  return r.monthlyBy === "weekdayOfMonth" ? [weekdayOf(toDay(s.startDate))] : ALL_DAYS;
}

/** The first weekday on which the schedule falls outside working hours, or null when it always fits (or no hours are set). */
export function outsideHours(s: Schedule, hours: HoursRange[]): Weekday | null {
  if (hours.length === 0) return null;
  const end = s.startMinute + s.durationMinutes;
  for (const day of weekdaysOf(s)) {
    const fits = hours.some((h) => h.weekday === day && h.startMinute <= s.startMinute && end <= h.endMinute);
    if (!fits) return day;
  }
  return null;
}

/** Validates a week of hours: ranges inside the day, start before end, no overlaps on a day. */
export function validateHours(hours: HoursRange[]): string | null {
  for (const h of hours) {
    if (!Number.isInteger(h.weekday) || h.weekday < 0 || h.weekday > 6) return "Unknown day of the week.";
    if (!Number.isInteger(h.startMinute) || !Number.isInteger(h.endMinute) || h.startMinute < 0 || h.endMinute > 1440 || h.startMinute >= h.endMinute) {
      return "Each day's start time must be before its end time.";
    }
  }
  for (const day of ALL_DAYS) {
    const ranges = hours.filter((h) => h.weekday === day).sort((a, b) => a.startMinute - b.startMinute);
    for (let i = 1; i < ranges.length; i++) if (ranges[i]!.startMinute < ranges[i - 1]!.endMinute) return "Working hours on the same day cannot overlap.";
  }
  return null;
}
