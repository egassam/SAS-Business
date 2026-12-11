import { describe, expect, it } from "vitest";
import { describeWaitlistTimes, fitsWaitlistTimes, offerStart, openingsText, timeOfDay } from "../src/waitlist.js";

describe("waitlist", () => {
  it("splits the day into morning, afternoon and evening", () => {
    expect(timeOfDay(9 * 60)).toBe("morning");
    expect(timeOfDay(11 * 60 + 59)).toBe("morning");
    expect(timeOfDay(12 * 60)).toBe("afternoon");
    expect(timeOfDay(16 * 60 + 59)).toBe("afternoon");
    expect(timeOfDay(17 * 60)).toBe("evening");
  });

  it("matches the times asked for; none means any time", () => {
    expect(fitsWaitlistTimes(9 * 60, [])).toBe(true);
    expect(fitsWaitlistTimes(9 * 60, ["evening"])).toBe(false);
    expect(fitsWaitlistTimes(18 * 60, ["morning", "evening"])).toBe(true);
    expect(describeWaitlistTimes([])).toBe("Any time");
    expect(describeWaitlistTimes(["evening", "morning"])).toBe("Mornings or evenings");
  });

  it("offers the freed start, or the earliest open start inside the freed time", () => {
    const freed = { startMinute: 600, durationMinutes: 90 };
    expect(offerStart(freed, [540, 600, 630], 60)).toBe(600);
    expect(offerStart(freed, [540, 615, 630], 60)).toBe(615);
    // A 60-minute service can't start after 10:30 inside a 10:00-11:30 opening.
    expect(offerStart(freed, [660], 60)).toBeNull();
    // Only the times of day they asked for.
    expect(offerStart({ startMinute: 690, durationMinutes: 120 }, [690, 720], 60, ["afternoon"])).toBe(720);
  });

  it("writes openings with times and services, kept short", () => {
    expect(openingsText([{ service: "Swedish massage", times: [840, 990] }, { service: "Hot stone", times: [] }])).toBe("Swedish massage: 2:00 PM, 4:30 PM");
    const many = Array.from({ length: 12 }, (_, i) => ({ service: `Service number ${i}`, times: [540, 600, 660] }));
    const t = openingsText(many);
    expect(t.length).toBeLessThanOrEqual(240);
    expect(t.endsWith("…and more times")).toBe(true);
    const long = openingsText([{ service: "Massage", times: Array.from({ length: 40 }, (_, i) => 480 + i * 15) }]);
    expect(long.length).toBeLessThanOrEqual(240);
    expect(long.endsWith("and more")).toBe(true);
  });
});
