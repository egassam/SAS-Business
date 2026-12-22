import { utcToZoned, zonedToUtc } from "./imports.js";

/**
 * Time clock (review idea 19): hours worked from clocking in and out, for hourly staff.
 *
 * Federal rules (Fair Labor Standards Act): rest breaks of up to 20 minutes count as time worked (29 CFR 785.18), so a
 * short break marked unpaid is still paid here; overtime is anything over 40 hours in a workweek (29 CFR 778). The
 * workweek here is Sunday to Saturday. Some states add their own rules (like overtime after 8 hours in a day in
 * California), which this doesn't work out; the screen says so.
 */
export const SHORT_BREAK_MINUTES = 20;
export const WEEKLY_OVERTIME_HOURS = 40;
/** A shift still open after this long was probably forgotten. */
export const LONG_SHIFT_HOURS = 16;

const MIN = 60_000;
const HOUR = 60 * MIN;

export interface ClockBreak {
  start: number;
  end: number | null;
  paid: boolean;
}
export interface ClockShift {
  start: number;
  /** null while they're still clocked in. */
  end: number | null;
  breaks: ClockBreak[];
}
export interface ClockHours {
  /** Hours to the hundredth. */
  regular: number;
  overtime: number;
  days: Array<{ date: string; hours: number }>;
}

const nextDay = (date: string, n = 1) => new Date(Date.parse(`${date}T00:00:00Z`) + n * 24 * HOUR).toISOString().slice(0, 10);
/** The Sunday that starts a day's workweek. */
export const workweekStart = (date: string): string => nextDay(date, -new Date(`${date}T00:00:00Z`).getUTCDay());
const midnight = (date: string, timeZone: string) => zonedToUtc(Number(date.slice(0, 4)), Number(date.slice(5, 7)), Number(date.slice(8, 10)), 0, 0, 0, timeZone);

/** The parts of a shift that are paid: all of it, less unpaid breaks longer than 20 minutes. */
export function paidSpans(s: ClockShift, now: number): Array<[number, number]> {
  const end = s.end ?? now;
  const out = s.breaks
    .filter((b) => !b.paid && (b.end ?? end) - b.start > SHORT_BREAK_MINUTES * MIN)
    .sort((a, b) => a.start - b.start);
  const spans: Array<[number, number]> = [];
  let at = s.start;
  for (const b of out) {
    if (b.start > at) spans.push([at, Math.min(b.start, end)]);
    at = Math.max(at, b.end ?? end);
  }
  if (end > at) spans.push([at, end]);
  return spans;
}

export const paidMs = (s: ClockShift, now: number): number => paidSpans(s, now).reduce((t, [a, b]) => t + b - a, 0);
const hundredths = (ms: number) => Math.round((ms / HOUR) * 100) / 100;

/**
 * Hours from one day to another (both included), with overtime over 40 hours a workweek. Give every shift from the
 * start of the first day's workweek, so a pay period that starts midweek still counts that week's earlier hours.
 * A shift past midnight counts on the day each hour was worked.
 */
export function hoursWorked(shifts: ClockShift[], from: string, to: string, timeZone: string, now: number): ClockHours {
  const byDay = new Map<string, number>();
  for (const s of shifts) {
    for (const [a, b] of paidSpans(s, now)) {
      let at = a;
      while (at < b) {
        const date = utcToZoned(at, timeZone).date;
        const stop = Math.min(b, midnight(nextDay(date), timeZone));
        byDay.set(date, (byDay.get(date) ?? 0) + stop - at);
        at = stop;
      }
    }
  }
  const limit = WEEKLY_OVERTIME_HOURS * HOUR;
  const week = new Map<string, number>();
  let total = 0;
  let over = 0;
  const days: ClockHours["days"] = [];
  for (const date of [...byDay.keys()].sort()) {
    const ms = byDay.get(date)!;
    const key = workweekStart(date);
    const before = week.get(key) ?? 0;
    week.set(key, before + ms);
    if (date < from || date > to) continue;
    total += ms;
    over += Math.max(0, before + ms - Math.max(limit, before));
    days.push({ date, hours: hundredths(ms) });
  }
  const overtime = hundredths(over);
  return { regular: Math.round((hundredths(total) - overtime) * 100) / 100, overtime, days };
}

/** 7.5 becomes "7 h 30 min". */
export function hoursLabel(hours: number): string {
  const m = Math.round(hours * 60);
  return [Math.floor(m / 60) ? `${Math.floor(m / 60)} h` : "", m % 60 || !m ? `${m % 60} min` : ""].filter(Boolean).join(" ");
}
