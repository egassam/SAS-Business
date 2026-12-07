import { describe, expect, it } from "vitest";
import { CLIENT_CHANGE_HOURS, clientMayChange, firstFreeRoom, openSlots, roomNameProblem, slugify, isSlug, timesWithARoom } from "../src/booking.js";
import type { Schedule } from "../src/recurrence.js";

const TUE = "2026-12-01";
const nineToFive = [{ weekday: 2 as const, startMinute: 540, endMinute: 1020 }];
const q = (over: Partial<Parameters<typeof openSlots>[0]> = {}) =>
  openSlots({ date: TUE, durationMinutes: 60, hours: nineToFive, booked: [], timeOff: [], bufferMinutes: 0, earliestMinute: null, ...over });

describe("open times", () => {
  it("a day with a break: times before and after it, none during it", () => {
    // Tuesday 9:15 to 11:30, back at 2:00 until 6:00.
    const hours = [
      { weekday: 2 as const, startMinute: 555, endMinute: 690 },
      { weekday: 2 as const, startMinute: 840, endMinute: 1080 },
    ];
    const slots = q({ hours });
    expect(slots[0]).toBe(555); // 9:15
    expect(slots).toContain(630); // 10:30 ends at 11:30
    expect(slots.some((m) => m > 630 && m < 840)).toBe(false); // nothing over lunch
    expect(slots).toContain(840); // 2:00
    expect(slots.at(-1)).toBe(1020); // 5:00 ends at 6:00
  });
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

describe("rooms", () => {
  const visit = (startDate: string, startMinute: number, durationMinutes: number, recurrence: Schedule["recurrence"] = null): Schedule => ({ startDate, startMinute, durationMinutes, recurrence, skipDates: [] });
  const rooms = [
    { id: "r1", booked: [visit("2026-12-08", 600, 60)] }, // 10:00–11:00
    { id: "r2", booked: [visit("2026-12-01", 630, 90, { freq: "weekly", interval: 1, weekdays: [2], end: { type: "never" } })] }, // Tuesdays 10:30–12:00
  ];
  it("picks the first room free for the whole visit", () => {
    expect(firstFreeRoom(rooms, "2026-12-08", 540, 60)).toBe("r1"); // 9–10: both free, first wins
    expect(firstFreeRoom(rooms, "2026-12-08", 570, 60)).toBe("r2"); // 9:30–10:30: r1 busy, r2 free until 10:30
    expect(firstFreeRoom(rooms, "2026-12-08", 600, 60)).toBeNull(); // 10–11: both busy
    expect(firstFreeRoom(rooms, "2026-12-08", 660, 60)).toBe("r1"); // 11–12: r1 free again
    expect(firstFreeRoom(rooms, "2026-12-09", 600, 60)).toBe("r1"); // Wednesday: free
  });
  it("counts a repeating visit on every date it lands on", () => {
    expect(firstFreeRoom([rooms[1]!], "2027-03-02", 660, 30)).toBeNull();
    expect(firstFreeRoom([rooms[1]!], "2027-03-03", 660, 30)).toBe("r2");
  });
  it("keeps only times with a free room", () => {
    expect(timesWithARoom([540, 570, 600, 630, 660], rooms, "2026-12-08", 60)).toEqual([540, 570, 660]);
    expect(timesWithARoom([600], null, "2026-12-08", 60)).toEqual([600]);
  });
  it("checks room names", () => {
    expect(roomNameProblem(" ")).toBe("Enter a name for the room.");
    expect(roomNameProblem("x".repeat(41))).toMatch(/40 characters/);
    expect(roomNameProblem("Couples room")).toBeNull();
  });
});
