import { describe, expect, it } from "vitest";
import { CLIENT_CHANGE_HOURS, clientMayChange, openSlots, slugify, isSlug } from "../src/booking.js";
import type { Schedule } from "../src/recurrence.js";

const TUE = "2026-12-01";
const nineToFive = [{ weekday: 2 as const, startMinute: 540, endMinute: 1020 }];
const q = (over: Partial<Parameters<typeof openSlots>[0]> = {}) =>
  openSlots({ date: TUE, durationMinutes: 60, hours: nineToFive, booked: [], timeOff: [], bufferMinutes: 0, earliestMinute: null, ...over });

describe("open times", () => {
  it("fills working hours in 15-minute steps, ending in time", () => {
    const slots = q();
    expect(slots[0]).toBe(540);
    expect(slots.at(-1)).toBe(960); // 4:00 PM is the last 60-minute start before 5:00 PM
    expect(slots).toHaveLength(29);
  });

  it("removes times that overlap a booking plus its buffer", () => {
    const booked: Schedule[] = [{ startDate: TUE, startMinute: 600, durationMinutes: 60, recurrence: null }];
    const slots = q({ booked, bufferMinutes: 15 });
    // Busy 9:45-11:15, so 9:00 is too long (ends 10:00 > 9:45); 8:45 is outside hours; 11:15 is the next start.
    expect(slots.filter((s) => s < 675)).toEqual([]);
    expect(slots).toContain(675);
    expect(slots).not.toContain(660);
  });

  it("blocks dates of a never-ending series far in the future", () => {
    const series: Schedule = { startDate: "2020-01-07", startMinute: 540, durationMinutes: 480, recurrence: { freq: "weekly", interval: 1, weekdays: [2], end: { type: "never" } } };
    expect(q({ booked: [series], date: "2040-01-03" })).toEqual([]); // a Tuesday 20+ years out
  });

  it("closes days off, non-working days and times too soon", () => {
    expect(q({ timeOff: [{ startDate: TUE, endDate: TUE }] })).toEqual([]);
    expect(q({ date: "2026-12-02" })).toEqual([]); // Wednesday: no hours
    expect(q({ earliestMinute: 900 })).toEqual([900, 915, 930, 945, 960]);
  });

  it("counts a late visit the day before that runs past midnight", () => {
    const hours = [{ weekday: 2 as const, startMinute: 0, endMinute: 240 }];
    const late: Schedule = { startDate: "2026-11-30", startMinute: 23 * 60, durationMinutes: 120, recurrence: null };
    expect(q({ hours, booked: [late] })[0]).toBe(60);
  });
});

describe("booking page names", () => {
  it("makes and checks web-friendly names", () => {
    expect(slugify("Healing Hands Massage & Spa!")).toBe("healing-hands-massage-spa");
    expect(slugify("Zoë's Studio")).toBe("zoe-s-studio");
    expect(isSlug("healing-hands")).toBe(true);
    expect(isSlug("-bad")).toBe(false);
  });
});

describe("client changes by link", () => {
  it("are allowed up to 24 hours before the visit, not after", () => {
    const start = Date.parse("2026-12-10T15:00:00Z");
    expect(CLIENT_CHANGE_HOURS).toBe(24);
    expect(clientMayChange(start, start - 25 * 3_600_000)).toBe(true);
    expect(clientMayChange(start, start - 24 * 3_600_000)).toBe(true);
    expect(clientMayChange(start, start - 24 * 3_600_000 + 1)).toBe(false);
    expect(clientMayChange(start, start + 1)).toBe(false);
  });
});
