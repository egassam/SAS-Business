import type { HoursRange } from "./availability.js";
import { occurrenceDays, toDay, weekdayOf, type Schedule } from "./recurrence.js";

/**
 * Open times for online booking on one date: inside working hours, clear of
 * every booked visit (with a buffer on each side), not during time off, and
 * not too soon. Repeating series count on every date they land on.
 */
export interface SlotQuery {
  date: string;
  durationMinutes: number;
  hours: HoursRange[];
  /** Every appointment and series for the staff member. */
  booked: Schedule[];
  /** Whole days off (YYYY-MM-DD ranges, inclusive). */
  timeOff: Array<{ startDate: string; endDate: string }>;
  /** Minutes to keep free before and after each visit. */
  bufferMinutes: number;
  /** Earliest start allowed on this date, in minutes after midnight (for minimum notice); null if none. */
  earliestMinute: number | null;
  stepMinutes?: number;
}

export function openSlots(q: SlotQuery): number[] {
  const day = toDay(q.date);
  if (q.timeOff.some((t) => t.startDate <= q.date && q.date <= t.endDate)) return [];
  const ranges = q.hours.filter((h) => h.weekday === weekdayOf(day));
  if (!ranges.length) return [];
  // Busy minutes on this date (visits from the day before can run past midnight).
  const busy: Array<[number, number]> = [];
  for (const s of q.booked) {
    for (const d of occurrenceDays(s, day - 1, day + 2)) {
      const start = (d - day) * 1440 + s.startMinute;
      busy.push([start - q.bufferMinutes, start + s.durationMinutes + q.bufferMinutes]);
    }
  }
  const step = q.stepMinutes ?? 15;
  const out: number[] = [];
  for (const r of ranges) {
    for (let start = Math.ceil(r.startMinute / step) * step; start + q.durationMinutes <= r.endMinute; start += step) {
      if (q.earliestMinute !== null && start < q.earliestMinute) continue;
      const end = start + q.durationMinutes;
      if (busy.some(([b0, b1]) => start < b1 && b0 < end)) continue;
      out.push(start);
    }
  }
  return [...new Set(out)].sort((a, b) => a - b);
}

/** A web-address-friendly name, e.g. "Healing Hands Massage" -> "healing-hands-massage". */
export function slugify(name: string): string {
  return (
    name
      .normalize("NFKD")
      .replace(/[̀-ͯ]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 50) || "booking"
  );
}

export function isSlug(v: string): boolean {
  return /^[a-z0-9](?:[a-z0-9-]{1,48}[a-z0-9])$/.test(v);
}

/** Clients may cancel or reschedule a visit from their email link up to this many hours before it starts (owner, 2026-12-01). */
export const CLIENT_CHANGE_HOURS = 24;

/** Whether a client may still change a visit starting at `startsAtMs` themselves (closer than that, they call). */
export function clientMayChange(startsAtMs: number, nowMs: number): boolean {
  return nowMs <= startsAtMs - CLIENT_CHANGE_HOURS * 3_600_000;
}
