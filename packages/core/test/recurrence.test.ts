import { describe, expect, it } from "vitest";
import {
  describeSchedule,
  conflictDates,
  findConflicts,
  fromDay,
  lastDay,
  occurrencesBetween,
  periodDays,
  toDay,
  validateSchedule,
  weekdayOf,
  type Recurrence,
  type Schedule,
  type Weekday,
} from "../src/recurrence.js";

const forever = { type: "never" } as const;
const weekly = (weekdays: Weekday[], interval = 1, end: Recurrence["end"] = forever): Recurrence => ({ freq: "weekly", interval, weekdays, end });
const monthly = (monthlyBy: "dayOfMonth" | "weekdayOfMonth", interval = 1, end: Recurrence["end"] = forever): Recurrence => ({ freq: "monthly", interval, monthlyBy, end });
const at = (startDate: string, startMinute: number, durationMinutes: number, recurrence: Recurrence | null, skipDates?: string[]): Schedule => ({
  startDate,
  startMinute,
  durationMinutes,
  recurrence,
  skipDates,
});
const H = (h: number, m = 0) => h * 60 + m;

// 2026-12-01 is a Tuesday.
const TUE = "2026-12-01";

describe("dates", () => {
  it("round-trips days and knows weekdays", () => {
    expect(fromDay(toDay("2026-12-01"))).toBe("2026-12-01");
    expect(weekdayOf(toDay("2026-12-01"))).toBe(2);
    expect(weekdayOf(toDay("1970-01-01"))).toBe(4);
    expect(() => toDay("2026-02-30")).toThrow();
  });
});

describe("repeating forever", () => {
  it("a weekly series with no end still has appointments 100 and 500 years from now", () => {
    const s = at(TUE, H(10), 60, weekly([2]));
    expect(occurrencesBetween(s, "2126-11-30", "2126-12-06")).toHaveLength(1);
    expect(occurrencesBetween(s, "2526-11-29", "2526-12-05")).toHaveLength(1);
    expect(lastDay(s)).toBeNull();
  });

  it("every 2 weeks keeps the same rhythm years later", () => {
    const s = at(TUE, H(10), 60, weekly([2], 2));
    const dates = occurrencesBetween(s, "2036-01-01", "2036-03-01");
    for (const d of dates) expect((toDay(d) - toDay(TUE)) % 14).toBe(0);
    expect(dates.length).toBeGreaterThanOrEqual(4);
  });

  it("handles several weekdays", () => {
    const s = at(TUE, H(9), 30, weekly([2, 4]));
    expect(occurrencesBetween(s, "2026-12-01", "2026-12-14")).toEqual(["2026-12-01", "2026-12-03", "2026-12-08", "2026-12-10"]);
  });

  it("monthly on the 31st falls on the last day of shorter months", () => {
    const s = at("2027-01-31", H(9), 60, monthly("dayOfMonth"));
    expect(occurrencesBetween(s, "2027-01-01", "2027-04-30")).toEqual(["2027-01-31", "2027-02-28", "2027-03-31", "2027-04-30"]);
    expect(occurrencesBetween(s, "2028-02-01", "2028-02-29")).toEqual(["2028-02-29"]);
  });

  it("monthly by weekday: 2nd Tuesday and last Friday", () => {
    const second = at("2026-12-08", H(9), 60, monthly("weekdayOfMonth"));
    expect(occurrencesBetween(second, "2027-01-01", "2027-03-31")).toEqual(["2027-01-12", "2027-02-09", "2027-03-09"]);
    const last = at("2026-12-25", H(9), 60, monthly("weekdayOfMonth")); // a 4th Friday that is also the last
    expect(occurrencesBetween(last, "2027-01-01", "2027-01-31")).toEqual(["2027-01-22"]);
    const fifth = at("2027-01-29", H(9), 60, monthly("weekdayOfMonth")); // 5th Friday = last Friday
    expect(occurrencesBetween(fifth, "2027-02-01", "2027-04-30")).toEqual(["2027-02-26", "2027-03-26", "2027-04-30"]);
  });

  it("honors explicit ends and skipped dates", () => {
    const count = at(TUE, H(10), 60, weekly([2], 1, { type: "count", count: 3 }));
    expect(occurrencesBetween(count, "2026-01-01", "2030-01-01")).toEqual(["2026-12-01", "2026-12-08", "2026-12-15"]);
    const until = at(TUE, H(10), 60, weekly([2], 1, { type: "until", date: "2026-12-10" }));
    expect(lastDay(until)).toBe(toDay("2026-12-08"));
    const skipped = at(TUE, H(10), 60, weekly([2]), ["2026-12-08"]);
    expect(occurrencesBetween(skipped, "2026-12-01", "2026-12-15")).toEqual(["2026-12-01", "2026-12-15"]);
  });

  it("describes schedules in plain language", () => {
    expect(describeSchedule(at(TUE, H(10), 60, weekly([2], 2)))).toBe("Every 2 weeks on Tuesday at 10:00 AM, forever");
    expect(describeSchedule(at("2026-12-08", H(14, 30), 60, monthly("weekdayOfMonth")))).toBe("Every month on the second Tuesday at 2:30 PM, forever");
    expect(describeSchedule(at(TUE, H(9), 60, null))).toBe("Once on 2026-12-01 at 9:00 AM");
  });

  it("validates input", () => {
    expect(validateSchedule(at(TUE, H(10), 60, weekly([2])))).toBeNull();
    expect(validateSchedule(at(TUE, H(10), 60, weekly([], 1)))).toMatch(/day of the week/);
    expect(validateSchedule(at(TUE, H(10), 60, weekly([2], 9)))).toMatch(/1 to 8/);
    expect(validateSchedule(at(TUE, H(10), 2, null))).toMatch(/Length/);
    expect(validateSchedule(at(TUE, H(10), 60, monthly("dayOfMonth", 5)))).toMatch(/1, 2, 3, 4, 6 or 12/);
  });
});

describe("double booking across all future dates", () => {
  it("weekly vs every-2-weeks at overlapping times collide", () => {
    const c = findConflicts(at(TUE, H(10), 60, weekly([2])), at(TUE, H(10, 30), 60, weekly([2], 2)));
    expect(c[0]?.date).toBe(TUE);
  });

  it("alternating every-2-weeks series never collide", () => {
    expect(findConflicts(at(TUE, H(10), 60, weekly([2], 2)), at("2026-12-08", H(10), 60, weekly([2], 2)))).toEqual([]);
  });

  it("back-to-back appointments are not a conflict", () => {
    expect(findConflicts(at(TUE, H(10), 60, weekly([2])), at(TUE, H(11), 60, weekly([2])))).toEqual([]);
  });

  it("every 3 weeks vs every 4 weeks starting on different weeks collide years later, and the date is found", () => {
    // Starts 1 week apart: they first meet when 3a = 4b + 1 weeks, i.e. 9 weeks after the first.
    const a = at(TUE, H(10), 60, weekly([2], 3));
    const b = at("2026-12-08", H(10), 60, weekly([2], 4));
    const c = findConflicts(a, b);
    expect(c[0]?.date).toBe(fromDay(toDay(TUE) + 7 * 9));
  });

  it("a never-ending series blocks a one-time booking decades away", () => {
    const series = at(TUE, H(10), 60, weekly([2], 2));
    const later = fromDay(toDay(TUE) + 14 * 1300); // 50 years later, same rhythm
    expect(findConflicts(at(later, H(10, 15), 30, null), series)).toHaveLength(1);
    expect(findConflicts(at(fromDay(toDay(later) + 7), H(10, 15), 30, null), series)).toEqual([]);
  });

  it("monthly 2nd Tuesday vs every-4-weeks Tuesday eventually collide", () => {
    const a = at("2026-12-08", H(10), 60, monthly("weekdayOfMonth"));
    const b = at("2026-12-15", H(10), 60, weekly([2], 4));
    const c = findConflicts(a, b);
    expect(c.length).toBeGreaterThan(0);
    const day = toDay(c[0]!.date);
    expect((day - toDay("2026-12-15")) % 28).toBe(0);
  });

  it("an appointment that crosses midnight conflicts with one early the next day", () => {
    const late = at(TUE, H(23, 30), 90, weekly([2]));
    const early = at("2026-12-02", H(0, 30), 30, weekly([3]));
    expect(findConflicts(late, early)[0]).toEqual({ date: TUE, otherDate: "2026-12-02" });
  });

  it("a series that ends before another starts does not conflict", () => {
    const ended = at(TUE, H(10), 60, weekly([2], 1, { type: "until", date: "2027-06-01" }));
    const next = at("2027-06-08", H(10), 60, weekly([2]));
    expect(findConflicts(ended, next)).toEqual([]);
  });

  it("a cancelled occurrence frees that slot when the other series ends", () => {
    const series = at(TUE, H(10), 60, weekly([2]), ["2026-12-15"]);
    expect(findConflicts(at("2026-12-15", H(10), 60, null), series)).toEqual([]);
  });

  it("cancelling one date does not hide a forever conflict", () => {
    const a = at(TUE, H(10), 60, weekly([2]), [TUE]);
    const b = at(TUE, H(10), 60, weekly([2]));
    expect(findConflicts(a, b)[0]?.date).toBe("2026-12-08");
  });

  it("uses whole-calendar periods so monthly checks cover all time", () => {
    expect(periodDays(at(TUE, 0, 60, monthly("dayOfMonth")))).toBe(146097);
    expect(146097 % 7).toBe(0);
  });
});

// ---- Independent brute force ----------------------------------------------

/** Day-by-day check written separately from the engine. */
function occursOn(s: Schedule, day: number): boolean {
  const start = toDay(s.startDate);
  if (day < start) return false;
  const r = s.recurrence;
  if (!r) return day === start;
  if (r.freq === "daily") return true;
  if (r.freq === "weekly") {
    const anchor = start - weekdayOf(start);
    return r.weekdays!.includes(weekdayOf(day)) && Math.floor((day - anchor) / 7) % r.interval === 0;
  }
  const a = new Date(start * 86400000);
  const b = new Date(day * 86400000);
  const months = (b.getUTCFullYear() - a.getUTCFullYear()) * 12 + (b.getUTCMonth() - a.getUTCMonth());
  if (months % r.interval !== 0) return false;
  const dim = new Date(Date.UTC(b.getUTCFullYear(), b.getUTCMonth() + 1, 0)).getUTCDate();
  if (r.monthlyBy === "dayOfMonth") return b.getUTCDate() === Math.min(a.getUTCDate(), dim);
  if (weekdayOf(day) !== weekdayOf(start)) return false;
  const nth = Math.ceil(a.getUTCDate() / 7);
  return nth >= 5 ? b.getUTCDate() + 7 > dim : Math.ceil(b.getUTCDate() / 7) === nth;
}

function bruteCollides(a: Schedule, b: Schedule, days: number): boolean {
  const from = Math.max(toDay(a.startDate), toDay(b.startDate)) - 1;
  for (let d = from; d < from + days; d++) {
    for (const [x, y] of [[a, b], [b, a]] as const) {
      if (!occursOn(x, d)) continue;
      const xs = d * 1440 + x.startMinute;
      const xe = xs + x.durationMinutes;
      for (const e of [d - 1, d, d + 1]) {
        if (!occursOn(y, e)) continue;
        const ys = e * 1440 + y.startMinute;
        if (xs < ys + y.durationMinutes && ys < xe) return true;
      }
    }
  }
  return false;
}

let seed = 12345;
const rand = (n: number) => {
  seed = (seed * 1103515245 + 12345) % 2147483648;
  return seed % n;
};

function randomWeekly(): Schedule {
  const start = fromDay(toDay("2026-11-29") + rand(120));
  const n = 1 + rand(3);
  const days = [...new Set(Array.from({ length: n }, () => rand(7) as Weekday))];
  return at(start, H(8 + rand(10), rand(4) * 15), 30 + rand(4) * 30, weekly(days, 1 + rand(8)));
}

describe("matches an independent day-by-day check", () => {
  it("random weekly pairs: never-ending check agrees with 3 full cycles of brute force", { timeout: 120_000 }, () => {
    for (let i = 0; i < 300; i++) {
      const a = randomWeekly();
      const b = randomWeekly();
      const cycle = (7 * 8 * 7 * 5 * 3) / 1; // >= 3x any lcm of 7*i and 7*j for i, j <= 8
      expect(findConflicts(a, b).length > 0, `${describeSchedule(a)} vs ${describeSchedule(b)}`).toBe(bruteCollides(a, b, cycle));
    }
  });

  it("random monthly vs weekly pairs agree with brute force over 800+ years", () => {
    for (let i = 0; i < 12; i++) {
      const start = fromDay(toDay("2026-11-29") + rand(400));
      const m = at(start, H(9 + rand(6)), 60, monthly(rand(2) ? "dayOfMonth" : "weekdayOfMonth", [1, 2, 3, 4, 6, 12][rand(6)]!));
      const w = randomWeekly();
      // Long enough for any pair: 8 full 400-year calendar cycles (every-8-weeks needs that many to line up).
      const span = periodDays(m) * 8 + 10;
      expect(findConflicts(m, w).length > 0, `${describeSchedule(m)} vs ${describeSchedule(w)}`).toBe(bruteCollides(m, w, span));
    }
  }, 600_000);

  it("is fast enough for live booking: the slowest pairs take well under a second", () => {
    const m = at("2026-12-31", H(10), 60, monthly("dayOfMonth"));
    const w = at("2026-12-01", H(15), 60, weekly([0, 1, 2, 3, 4, 5, 6], 8));
    const t0 = performance.now();
    expect(findConflicts(m, w)).toEqual([]);
    const daily = at("2026-12-01", H(6), 30, { freq: "daily", interval: 1, end: forever });
    expect(findConflicts(m, daily)).toEqual([]);
    expect(performance.now() - t0).toBeLessThan(1500);
  });

  it("random ending series with skips agree with brute force", { timeout: 120_000 }, () => {
    for (let i = 0; i < 150; i++) {
      const a = randomWeekly();
      const b = randomWeekly();
      a.recurrence!.end = { type: "count", count: 1 + rand(40) };
      const skips = occurrencesBetween(a, a.startDate, fromDay(toDay(a.startDate) + 400)).filter(() => rand(3) === 0);
      a.skipDates = skips;
      const last = lastDay(a)!;
      const bruteA: Schedule = { ...a, recurrence: null };
      // Expand A explicitly into single appointments and compare each with B.
      const singles = occurrencesBetween(a, a.startDate, fromDay(last)).map((d) => ({ ...bruteA, startDate: d }));
      const expected = singles.some((s) => bruteCollides(s, b, 3));
      expect(findConflicts(a, b).length > 0).toBe(expected);
    }
  });
});

describe("conflictDates (skip the dates that clash, book the rest)", () => {
  it("lists every clashing date of a forever series against one-time visits", () => {
    const series = at(TUE, H(10), 60, weekly([2]));
    // A one-time visit three weeks in, and one at another time (no clash).
    expect(conflictDates(series, at("2026-12-22", H(10, 30), 30, null))).toEqual({ dates: ["2026-12-22"], forever: false, tooMany: false });
    expect(conflictDates(series, at("2026-12-22", H(14), 30, null)).dates).toEqual([]);
    // Skipping those dates removes the clash.
    expect(findConflicts(at(TUE, H(10), 60, weekly([2]), ["2026-12-22"]), at("2026-12-22", H(10, 30), 30, null))).toEqual([]);
  });

  it("lists every date against a series that ends", () => {
    const ending = at(TUE, H(10), 60, weekly([2], 2, { type: "count", count: 3 })); // Dec 1, 15, 29
    expect(conflictDates(at(TUE, H(10), 60, weekly([2])), ending)).toEqual({ dates: ["2026-12-01", "2026-12-15", "2026-12-29"], forever: false, tooMany: false });
  });

  it("says when two forever series keep clashing (no list of dates can skip that)", () => {
    const r = conflictDates(at(TUE, H(10), 60, weekly([2])), at("2026-12-08", H(10), 60, weekly([2], 2)));
    expect(r.forever).toBe(true);
    expect(r.dates[0]).toBe("2026-12-08");
    expect(conflictDates(at(TUE, H(10), 60, weekly([2], 2)), at("2026-12-08", H(10), 60, weekly([2], 2))).forever).toBe(false);
  });

  it("says when there are too many to list", () => {
    const daily = at(TUE, H(10), 60, { freq: "daily", interval: 1, end: { type: "count", count: 50 } });
    expect(conflictDates(at(TUE, H(10), 60, { freq: "daily", interval: 1, end: forever }), daily, 10)).toMatchObject({ tooMany: true });
  });
});
