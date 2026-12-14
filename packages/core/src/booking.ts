import type { HoursRange } from "./availability.js";
import { WAITLIST_TIMES, timeOfDay, type WaitlistTime } from "./waitlist.js";
import { occurrenceDays, toDay, weekdayOf, type Schedule } from "./recurrence.js";

/**
 * Open times for online booking on one date: inside working hours, clear of
 * every booked visit (with a buffer on each side), not during time off, and
 * not too soon. Repeating series count on every date they land on.
 *
 * Times are back to back (owner, 2026-12-07: "if I have an opening at 3:15 for 60
 * minutes I do not want to offer another time like 3:30"): each opening offers its
 * start, then the time the visit before would end (plus the buffer), and so on, so a
 * booking never leaves a gap too short to use. With minimum notice, the first time is
 * the earliest allowed, rounded up to a quarter hour.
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
}

/**
 * Busy minute ranges on a date, from every visit that lands on it (visits from the day
 * before can run past midnight; minutes count from this date's midnight), widened by a
 * buffer on each side.
 */
export function busyMinutes(booked: readonly Schedule[], date: string, bufferMinutes = 0): Array<[number, number]> {
  const day = toDay(date);
  const busy: Array<[number, number]> = [];
  for (const s of booked) {
    for (const d of occurrenceDays(s, day - 1, day + 2)) {
      const start = (d - day) * 1440 + s.startMinute;
      busy.push([start - bufferMinutes, start + s.durationMinutes + bufferMinutes]);
    }
  }
  return busy;
}

// ---- Rooms -------------------------------------------------------------------------------

export const MAX_ROOMS = 50;

export function roomNameProblem(name: string): string | null {
  const n = name.trim();
  if (!n) return "Enter a name for the room.";
  if (n.length > 40) return "Keep the room name to 40 characters or fewer.";
  return null;
}

/**
 * The first room (in the order given) that is free for a visit from `start` for
 * `duration` minutes on `date`, or null when every room is taken then.
 */
export function firstFreeRoom(rooms: ReadonlyArray<{ id: string; booked: readonly Schedule[] }>, date: string, start: number, duration: number): string | null {
  for (const r of rooms) {
    const busy = busyMinutes(r.booked, date);
    if (!busy.some(([b0, b1]) => start < b1 && b0 < start + duration)) return r.id;
  }
  return null;
}

/** Start times (from `times`) at which at least one of the rooms is free. With no rooms to check, every time. */
export function timesWithARoom(times: readonly number[], rooms: ReadonlyArray<{ id: string; booked: readonly Schedule[] }> | null, date: string, duration: number): number[] {
  if (!rooms) return [...times];
  return times.filter((t) => firstFreeRoom(rooms, date, t, duration) !== null);
}

export function openSlots(q: SlotQuery): number[] {
  const day = toDay(q.date);
  if (q.timeOff.some((t) => t.startDate <= q.date && q.date <= t.endDate)) return [];
  const ranges = q.hours.filter((h) => h.weekday === weekdayOf(day));
  if (!ranges.length) return [];
  const busy = busyMinutes(q.booked, q.date, q.bufferMinutes).sort((a, b) => a[0] - b[0]);
  const earliest = q.earliestMinute === null ? null : Math.ceil(q.earliestMinute / 15) * 15;
  const out: number[] = [];
  for (const r of ranges) {
    // The openings inside this working period: what is left once every busy range is taken out.
    const openings: Array<[number, number]> = [];
    let from = r.startMinute;
    for (const [b0, b1] of busy) {
      if (b1 <= from || b0 >= r.endMinute) continue;
      if (b0 > from) openings.push([from, b0]);
      from = Math.max(from, b1);
    }
    if (from < r.endMinute) openings.push([from, r.endMinute]);
    for (const [o0, o1] of openings) {
      for (let start = earliest !== null && earliest > o0 ? earliest : o0; start + q.durationMinutes <= o1; start += q.durationMinutes + q.bufferMinutes) out.push(start);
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

// ---- Deposits and time groups for online booking (owner, 2026-12-14) ---------------------------

/** A service's deposit: a set amount, or a percent of its price (rounded to the cent), never more than the price. 0 = none. */
export function depositCents(s: { priceCents: number; depositCents?: number | null; depositPct?: number | null }): number {
  let d = 0;
  if (s.depositCents) d = s.depositCents;
  else if (s.depositPct) d = Math.round((s.priceCents * s.depositPct) / 100);
  return Math.max(0, Math.min(d, s.priceCents));
}

/**
 * Whether cancelling now is in time for the deposit to be refunded: more than the late-cancel window
 * (in hours) before the visit starts. Both times in milliseconds.
 */
export function depositRefundable(startsAtMs: number, nowMs: number, lateHours: number): boolean {
  return startsAtMs - nowMs > lateHours * 3_600_000;
}

/** Open times grouped under Morning (before 12), Afternoon (12 to 5) and Evening (5 and after), as the waitlist does (owner, 2026-12-14); empty groups left out. */
export function groupTimes(times: readonly number[]): Array<{ id: WaitlistTime; label: string; times: number[] }> {
  return WAITLIST_TIMES.map((g) => ({ id: g.id, label: g.label, times: times.filter((t) => timeOfDay(t) === g.id) })).filter((g) => g.times.length > 0);
}
