/**
 * Customer retention: who is due for a visit, when to suggest the next one, and a few
 * plain numbers. Works on dates only (YYYY-MM-DD in the business's time zone); the
 * caller gathers each client's visits and bookings.
 */
import { fromDay, toDay } from "./recurrence.js";

export const RETENTION = {
  /** For someone who has come in once: check in this many days after. */
  firstVisitGapDays: 30,
  /** A usual gap is kept between these. */
  minGapDays: 7,
  maxGapDays: 180,
  /** Shown as "due" this many days before their usual time. */
  dueSoonDays: 7,
  /** Not in for this long: left to "we miss you" emails instead of the list. */
  lapsedAfterDays: 365,
  /** "Skip for now" hides someone for this long. */
  snoozeDays: 30,
  /** The numbers look back this far. */
  periodDays: 90,
  /** A new client has had this long to come back before they count in "came back". */
  comeBackDays: 30,
} as const;

export interface ClientHistory {
  /** Days the client came in: past booked visits (not no-shows) and checkouts. Any order; repeats are fine. */
  visits: string[];
  /** Booked visits, past and future: the day of each, and the day it was booked. */
  bookings: Array<{ date: string; bookedOn: string }>;
  snoozeUntil?: string | null;
  /** The owner said not to suggest this client. */
  off?: boolean;
}

export type RetentionState = "booked" | "not_due" | "due" | "late" | "lapsed" | "never" | "snoozed" | "off";

export interface RetentionStatus {
  state: RetentionState;
  lastVisit: string | null;
  nextVisit: string | null;
  /** How often they usually come, from their visits (null until they have two). */
  usualGapDays: number | null;
  dueDate: string | null;
  /** Days past the due date; negative means due in that many days. */
  daysLate: number | null;
}

const uniqueDays = (dates: string[]) => [...new Set(dates.map(toDay))].sort((a, b) => a - b);

/** How many days usually pass between visits: the middle gap, so one long break doesn't skew it. */
export function usualGapDays(visits: string[]): number | null {
  const days = uniqueDays(visits);
  if (days.length < 2) return null;
  const gaps = days.slice(1).map((d, i) => d - days[i]!).sort((a, b) => a - b);
  const mid = gaps.length / 2;
  const median = gaps.length % 2 ? gaps[Math.floor(mid)]! : (gaps[mid - 1]! + gaps[mid]!) / 2;
  return Math.min(RETENTION.maxGapDays, Math.max(RETENTION.minGapDays, Math.round(median)));
}

export function retentionStatus(h: ClientHistory, today: string): RetentionStatus {
  const t = toDay(today);
  const days = uniqueDays(h.visits).filter((d) => d <= t);
  const visited = new Set(days);
  const last = days.length ? days[days.length - 1]! : null;
  const next = uniqueDays(h.bookings.map((b) => b.date)).find((d) => d >= t && !visited.has(d)) ?? null;
  const usual = usualGapDays(days.map(fromDay));
  const due = last === null ? null : last + (usual ?? RETENTION.firstVisitGapDays);
  const base = {
    lastVisit: last === null ? null : fromDay(last),
    nextVisit: next === null ? null : fromDay(next),
    usualGapDays: usual,
    dueDate: due === null ? null : fromDay(due),
    daysLate: due === null ? null : t - due,
  };
  const state: RetentionState = h.off
    ? "off"
    : next !== null
      ? "booked"
      : last === null
        ? "never"
        : t - last > RETENTION.lapsedAfterDays
          ? "lapsed"
          : h.snoozeUntil && toDay(h.snoozeUntil) > t
            ? "snoozed"
            : t - due! > 0
              ? "late"
              : t - due! >= -RETENTION.dueSoonDays
                ? "due"
                : "not_due";
  return { state, ...base };
}

/** Someone to reach out to now. */
export const needsFollowUp = (s: RetentionStatus) => s.state === "due" || s.state === "late";

/**
 * The day to suggest for their next visit, booked at checkout: their usual gap (or 4
 * weeks), rounded to whole weeks so it lands on the same weekday.
 */
export function suggestedNextVisit(h: ClientHistory, visitDate: string): string {
  const gap = usualGapDays(h.visits) ?? 28;
  return fromDay(toDay(visitDate) + Math.max(1, Math.round(gap / 7)) * 7);
}

export interface RetentionNumbers {
  periodDays: number;
  /** Came in during the period. */
  activeClients: number;
  /** Visits in the period where the next visit was already booked by the end of that day. */
  visits: number;
  rebooked: number;
  /** First visit 30 to 120 days ago; how many have come in again since. */
  newClients: number;
  cameBack: number;
  due: number;
  late: number;
}

export function retentionNumbers(histories: ClientHistory[], today: string): RetentionNumbers {
  const t = toDay(today);
  const from = t - RETENTION.periodDays;
  const n: RetentionNumbers = { periodDays: RETENTION.periodDays, activeClients: 0, visits: 0, rebooked: 0, newClients: 0, cameBack: 0, due: 0, late: 0 };
  for (const h of histories) {
    const days = uniqueDays(h.visits).filter((d) => d <= t);
    const bookings = h.bookings.map((b) => ({ date: toDay(b.date), bookedOn: toDay(b.bookedOn) }));
    const recent = days.filter((d) => d >= from && d < t);
    if (days.some((d) => d >= from)) n.activeClients++;
    for (const v of recent) {
      n.visits++;
      if (bookings.some((b) => b.date > v && b.bookedOn <= v)) n.rebooked++;
    }
    const first = days[0];
    if (first !== undefined && first >= from - RETENTION.comeBackDays && first < t - RETENTION.comeBackDays) {
      n.newClients++;
      if (days.length > 1) n.cameBack++;
    }
    const s = retentionStatus(h, today);
    if (s.state === "due") n.due++;
    if (s.state === "late") n.late++;
  }
  return n;
}

/** A whole percent, or null with nothing to measure. */
export const percent = (part: number, whole: number) => (whole ? Math.round((part / whole) * 100) : null);
