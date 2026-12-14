import { describe, expect, it } from "vitest";
import { CLIENT_CHANGE_HOURS, clientMayChange, depositCents, depositRefundable, groupTimes, firstFreeRoom, openSlots, roomNameProblem, slugify, isSlug, timesWithARoom } from "../src/booking.js";
import type { Schedule } from "../src/recurrence.js";
import { timeOfDay } from "../src/waitlist.js";

const TUE = "2026-12-01";
const nineToFive = [{ weekday: 2 as const, startMinute: 540, endMinute: 1020 }];
const q = (over: Partial<Parameters<typeof openSlots>[0]> = {}) =>
  openSlots({ date: TUE, durationMinutes: 60, hours: nineToFive, booked: [], timeOff: [], bufferMinutes: 0, earliestMinute: null, ...over });

describe("open times", () => {
  it("a day with a break: times back to back before and after it, none during it", () => {
    // Tuesday 9:15 to 11:30, back at 2:00 until 6:00.
    const hours = [
      { weekday: 2 as const, startMinute: 555, endMinute: 690 },
      { weekday: 2 as const, startMinute: 840, endMinute: 1080 },
    ];
    expect(q({ hours })).toEqual([555, 615, 840, 900, 960, 1020]); // 9:15, 10:15; 2:00, 3:00, 4:00, 5:00
  });

  it("offers times back to back from the start of the day, ending in time", () => {
    expect(q()).toEqual([540, 600, 660, 720, 780, 840, 900, 960]); // 9:00 to 4:00, each an hour apart
    expect(q({ durationMinutes: 55, bufferMinutes: 5 })).toEqual([540, 600, 660, 720, 780, 840, 900, 960]); // 55 minutes plus 5 to turn over
  });

  it("an opening at 3:15 offers 3:15, not 3:30: no gap too short to book", () => {
    const booked: Schedule[] = [{ startDate: TUE, startMinute: 855, durationMinutes: 60, recurrence: null }]; // 2:15 to 3:15
    const slots = q({ booked });
    expect(slots).toContain(915); // 3:15
    expect(slots).not.toContain(930); // 3:30
    expect(slots.filter((s) => s >= 915)).toEqual([915]); // 3:15 to 4:15; 4:15 to 5:15 would run past 5:00
    // Before the visit: 9:00 to 2:15 gives 9:00 … 1:00, and nothing that runs into 2:15.
    expect(slots.filter((s) => s < 915)).toEqual([540, 600, 660, 720, 780]);
  });

  it("starts after a booking plus its buffer, and keeps the buffer between offered times", () => {
    const booked: Schedule[] = [{ startDate: TUE, startMinute: 600, durationMinutes: 60, recurrence: null }];
    const slots = q({ booked, bufferMinutes: 15 });
    // Busy 9:45 to 11:15: 9:00 would end at 10:00, too late; then 11:15, 12:30, 1:45, 3:00 (3:00 to 4:00; 4:15 would end after 5:00).
    expect(slots).toEqual([675, 750, 825, 900]);
  });

  it("blocks dates of a never-ending series far in the future", () => {
    const series: Schedule = { startDate: "2020-01-07", startMinute: 540, durationMinutes: 480, recurrence: { freq: "weekly", interval: 1, weekdays: [2], end: { type: "never" } } };
    expect(q({ booked: [series], date: "2040-01-03" })).toEqual([]); // a Tuesday 20+ years out
  });

  it("closes days off, non-working days and times too soon", () => {
    expect(q({ timeOff: [{ startDate: TUE, endDate: TUE }] })).toEqual([]);
    expect(q({ date: "2026-12-02" })).toEqual([]); // Wednesday: no hours
    expect(q({ earliestMinute: 900 })).toEqual([900, 960]); // from 3:00, back to back
    expect(q({ earliestMinute: 905 })).toEqual([915]); // rounded up to 3:15; 4:15 would end after 5:00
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

describe("deposits and time groups (2026-12-14)", () => {
  it("a deposit is a set amount or a percent of the price, never more than the price", () => {
    expect(depositCents({ priceCents: 8000 })).toBe(0);
    expect(depositCents({ priceCents: 8000, depositCents: 2000 })).toBe(2000);
    expect(depositCents({ priceCents: 1500, depositCents: 2000 })).toBe(1500);
    expect(depositCents({ priceCents: 8550, depositPct: 25 })).toBe(2138);
    expect(depositCents({ priceCents: 0, depositPct: 50 })).toBe(0);
  });
  it("a deposit is refunded only with more notice than the late-cancel window", () => {
    const start = Date.UTC(2026, 11, 20, 15);
    expect(depositRefundable(start, start - 25 * 3_600_000, 24)).toBe(true);
    expect(depositRefundable(start, start - 24 * 3_600_000, 24)).toBe(false);
    expect(depositRefundable(start, start - 60_000, 0)).toBe(true);
  });
  it("times group under Morning (before 12), Afternoon (12 to 5) and Evening (5 and after)", () => {
    expect(timeOfDay(719)).toBe("morning");
    expect(timeOfDay(720)).toBe("afternoon");
    expect(timeOfDay(1019)).toBe("afternoon");
    expect(timeOfDay(1020)).toBe("evening");
    expect(groupTimes([540, 600, 1080])).toEqual([
      { id: "morning", label: "Morning", times: [540, 600] },
      { id: "evening", label: "Evening", times: [1080] },
    ]);
    expect(groupTimes([])).toEqual([]);
  });
});
