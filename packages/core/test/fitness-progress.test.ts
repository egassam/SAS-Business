import { describe, expect, it } from "vitest";
import { beats, bestsOf, bodyProblem, bodyText, goalPercent } from "../src/index.js";

const s = (day: string, set: object, measure = "weight_reps", exerciseId = "a") => ({ exerciseId, name: "Leg press", measure: measure as "weight_reps", day, set });

describe("workout progress", () => {
  it("finds the best: heavier, then more reps; and each day's best for the chart", () => {
    expect(beats("weight_reps", { weight: 100, reps: 9 }, { weight: 100, reps: 8 })).toBe(true);
    expect(beats("weight_reps", { weight: 90, reps: 20 }, { weight: 100, reps: 1 })).toBe(false);
    expect(beats("weight_reps", { weight: 100, reps: 8 }, { weight: 100, reps: 8 })).toBe(false);
    const [b] = bestsOf([s("2026-12-10", { weight: 95, reps: 8 }), s("2026-12-05", { weight: 100, reps: 5 }), s("2026-12-05", { weight: 90, reps: 5 }), s("2026-12-01", { weight: 80, reps: 8 })]);
    expect(b).toMatchObject({ set: { weight: 100, reps: 5 }, day: "2026-12-05", unit: "lb", points: [{ value: 80 }, { value: 100 }, { value: 95 }] });
    expect(goalPercent({ kind: "lift", exerciseId: "a", name: "", weight: 200, by: null }, [b!])).toBe(50);
  });
  it("keeps the first day a best was reached, and charts cardio by distance when there is one", () => {
    expect(bestsOf([s("2026-12-10", { reps: 5 }, "reps"), s("2026-12-01", { reps: 5 }, "reps")])[0]!.day).toBe("2026-12-01");
    expect(bestsOf([s("2026-12-10", { minutes: 20, distance: 2 }, "cardio"), s("2026-12-01", { minutes: 30 }, "cardio")])[0]).toMatchObject({ unit: "miles", day: "2026-12-10" });
    expect(bestsOf([s("2026-12-01", { minutes: 30 }, "cardio")])[0]!.unit).toBe("minutes");
  });
  it("checks body numbers", () => {
    expect(bodyProblem({})).toMatch(/at least one/);
    expect(bodyProblem({ weight: 0 })).toMatch(/Body weight/);
    expect(bodyProblem({ waist: 500 })).toMatch(/Waist/);
    expect(bodyProblem({ weight: 180.5, waist: 34 })).toBeNull();
    expect(bodyText({ waist: 34, weight: 180.5 })).toBe("Body weight 180.5 lb, Waist 34 in");
  });
});
