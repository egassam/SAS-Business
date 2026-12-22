import { describe, expect, it } from "vitest";
import { checkinText, slipReasons, weekOf } from "../src/index.js";

const fine = { today: "2026-12-22", away: 3, awayLimit: 14, missed: 1, lastWorkout: "2026-12-20", lastCheckin: "2026-12-14" };
describe("weekly check-in and slipping away", () => {
  it("weeks start on Monday", () => {
    expect([weekOf("2026-12-21"), weekOf("2026-12-22"), weekOf("2026-12-27"), weekOf("2026-12-28")]).toEqual(["2026-12-21", "2026-12-21", "2026-12-21", "2026-12-28"]);
    expect(checkinText({ week: 4, energy: 1, sleep: 3, note: "" })).toBe("Workouts: Good, Energy: Rough, Sleep: OK");
  });
  it("says why, and nothing when all is well or never started", () => {
    expect(slipReasons(fine)).toEqual([]);
    expect(slipReasons({ ...fine, away: null, missed: 0, lastWorkout: null, lastCheckin: null })).toEqual([]);
    expect(slipReasons({ ...fine, away: 14, missed: 2, lastWorkout: "2026-12-08", lastCheckin: "2026-11-30" })).toEqual([
      "Hasn't come in for 14 days", "Cancelled or missed 2 visits in the last 30 days", "No workout logged for 14 days", "No weekly check-in for 2 weeks",
    ]);
    // Last week's isn't done, but only one was missed.
    expect(slipReasons({ ...fine, lastCheckin: "2026-12-07" })).toEqual([]);
  });
});
