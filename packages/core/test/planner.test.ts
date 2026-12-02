import { describe, expect, it } from "vitest";
import { holidaysIn, monthIdeas, postProblem, POST_LIMITS } from "../src/planner.js";

describe("post planner", () => {
  it("knows the holidays that move each year", () => {
    expect(holidaysIn(2026, 5).map((h) => [h.date, h.name])).toEqual([["2026-05-10", "Mother's Day"], ["2026-05-25", "Memorial Day"]]);
    expect(holidaysIn(2026, 11).map((h) => h.date)).toEqual(["2026-11-26", "2026-11-27", "2026-11-28"]);
    expect(holidaysIn(2027, 11)[0]).toEqual({ date: "2027-11-25", name: "Thanksgiving", theme: "thanks" });
    expect(holidaysIn(2026, 9)[0]!.date).toBe("2026-09-07");
    expect(holidaysIn(2026, 6)[0]!.date).toBe("2026-06-21");
    expect(holidaysIn(2026, 3)).toEqual([]);
  });
  it("fills a month with holiday posts and a weekly rhythm in the business's words", () => {
    const ideas = monthIdeas(2026, 12, "massage", "Healing Hands");
    expect(ideas.find((i) => i.date === "2026-12-24")!.caption).toMatch(/^Christmas Eve is coming! A Healing Hands gift certificate/);
    const tuesdays = ideas.filter((i) => i.caption.startsWith("Tip Tuesday"));
    expect(tuesdays.map((i) => i.date)).toEqual(["2026-12-01", "2026-12-08", "2026-12-15", "2026-12-22", "2026-12-29"]);
    expect(new Set(tuesdays.map((i) => i.caption)).size).toBe(5); // a different tip each week
    // Thursdays Dec 3, 10, 17; Dec 24 and 31 are holidays (Christmas Eve, New Year's Eve), which take those days.
    expect(ideas.filter((i) => i.caption.includes("spots are still open")).map((i) => i.date)).toEqual(["2026-12-03", "2026-12-10", "2026-12-17"]);
    expect(ideas.filter((i) => i.caption.includes("special this month")).map((i) => i.date)).toEqual(["2026-12-05"]);
    expect(ideas.every((i) => i.caption.includes("#massage"))).toBe(true);
    expect(ideas.map((i) => i.date)).toEqual([...ideas.map((i) => i.date)].sort());
    expect(ideas.every((i) => i.caption.length <= POST_LIMITS.caption)).toBe(true);
    // A holiday on a Thursday replaces that week's "open spots" post.
    const nov = monthIdeas(2026, 11, "salon", "Glow");
    expect(nov.filter((i) => i.date === "2026-11-26")).toHaveLength(1);
    expect(nov.find((i) => i.date === "2026-11-26")!.caption).toMatch(/^Happy Thanksgiving!/);
  });
  it("explains what is wrong with a post", () => {
    expect(postProblem({ date: "", caption: "x", channels: ["instagram"], notes: "" })).toBe("Choose the date.");
    expect(postProblem({ date: "2026-12-01", caption: " ", channels: ["instagram"], notes: "" })).toMatch(/Write the caption/);
    expect(postProblem({ date: "2026-12-01", caption: "x", channels: [], notes: "" })).toMatch(/Choose where/);
    expect(postProblem({ date: "2026-12-01", caption: "x".repeat(2201), channels: ["instagram"], notes: "" })).toMatch(/2,200/);
    expect(postProblem({ date: "2026-12-01", caption: "Hello", channels: ["facebook"], notes: "" })).toBeNull();
  });
});
