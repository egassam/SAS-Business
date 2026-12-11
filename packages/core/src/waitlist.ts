import { formatMinute } from "./recurrence.js";

/**
 * Waitlist that fills cancellations, and last-minute openings posts (owner, 2026-12-11).
 */

export const WAITLIST_TIMES = [
  { id: "morning", label: "Morning", hint: "Before noon" },
  { id: "afternoon", label: "Afternoon", hint: "Noon to 5 PM" },
  { id: "evening", label: "Evening", hint: "5 PM or later" },
] as const;
export type WaitlistTime = (typeof WAITLIST_TIMES)[number]["id"];
export const WAITLIST_TIME_IDS = WAITLIST_TIMES.map((t) => t.id) as WaitlistTime[];

/** The part of the day a start time falls in. */
export function timeOfDay(minute: number): WaitlistTime {
  return minute < 12 * 60 ? "morning" : minute < 17 * 60 ? "afternoon" : "evening";
}

/** Whether a start time suits what the person asked for (none chosen means any time). */
export function fitsWaitlistTimes(minute: number, times: readonly string[]): boolean {
  return times.length === 0 || times.includes(timeOfDay(minute));
}

/** "Mornings or evenings", "Any time". */
export function describeWaitlistTimes(times: readonly string[]): string {
  if (!times.length || times.length === WAITLIST_TIMES.length) return "Any time";
  const words = WAITLIST_TIMES.filter((t) => times.includes(t.id)).map((t) => `${t.label.toLowerCase()}s`);
  const s = words.join(" or ");
  return s[0]!.toUpperCase() + s.slice(1);
}

/**
 * The start time to offer from a freed visit: the visit's own start if the service fits there,
 * otherwise the earliest open start inside the freed time. Null when nothing fits.
 */
export function offerStart(freed: { startMinute: number; durationMinutes: number }, openTimes: readonly number[], serviceMinutes: number, times: readonly string[] = []): number | null {
  const last = freed.startMinute + freed.durationMinutes - serviceMinutes;
  const inside = openTimes.filter((t) => t >= freed.startMinute && t <= last && fitsWaitlistTimes(t, times)).sort((a, b) => a - b);
  if (inside.includes(freed.startMinute)) return freed.startMinute;
  return inside[0] ?? null;
}

/** One service and its open start times, for an openings post. */
export interface OpeningsLine {
  service: string;
  times: number[];
}

/**
 * The words of a last-minute openings post or email: times and service names, no provider names
 * (owner, 2026-12-11). Kept under `max` characters; what doesn't fit becomes "and more".
 */
export function openingsText(lines: readonly OpeningsLine[], max = 240): string {
  const rows = lines.filter((l) => l.times.length).map((l) => `${l.service}: ${l.times.map(formatMinute).join(", ")}`);
  const out: string[] = [];
  for (const r of rows) {
    const next = [...out, r].join("\n");
    if (next.length > max - 14) {
      out.push("…and more times");
      break;
    }
    out.push(r);
  }
  // A single line longer than the limit is cut at a time.
  if (out.length === 1 && out[0] === "…and more times" && rows[0]) {
    const cut = rows[0].slice(0, max - 20);
    return `${cut.slice(0, cut.lastIndexOf(","))}, and more`;
  }
  return out.join("\n");
}
