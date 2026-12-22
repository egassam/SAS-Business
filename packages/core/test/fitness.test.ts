import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { BODY_REGIONS, STARTER_EXERCISES, areasForRegion, cleanSet, newFitnessCode, setProblem, setText, swapsFor, videoLinkProblem } from "../src/index.js";

describe("workouts", () => {
  it("knows what every spot on the body map loads", () => {
    for (const r of BODY_REGIONS) expect(areasForRegion(r.id), r.id).not.toEqual([]);
    expect(areasForRegion("nowhere")).toEqual([]);
  });

  it("comes with a list whose swaps exist, and never offers a swap that loads the sore spot", () => {
    const byKey = new Map(STARTER_EXERCISES.map((e) => [e.key, e]));
    expect(byKey.size).toBe(STARTER_EXERCISES.length);
    for (const e of STARTER_EXERCISES) {
      expect(e.howTo.length, e.key).toBeGreaterThan(20);
      const swaps = e.swaps.map((k) => byKey.get(k));
      expect(swaps, e.key).not.toContain(undefined);
      expect(e.swaps).not.toContain(e.key);
      // At least one swap for a sore spot in any area the exercise loads.
      for (const r of BODY_REGIONS.filter((x) => areasForRegion(x.id).some((a) => e.areas.includes(a)))) {
        const ok = swapsFor(swaps as typeof STARTER_EXERCISES, r.id);
        expect(ok.length, `${e.key} with sore ${r.id}`).toBeGreaterThan(0);
        for (const s of ok) expect(s.areas.some((a) => areasForRegion(r.id).includes(a))).toBe(false);
      }
    }
  });

  it("checks sets and keeps only what the exercise uses", () => {
    expect(setProblem("weight_reps", { weight: 135, reps: 8 })).toBeNull();
    expect(setProblem("weight_reps", { weight: 0, reps: 8 })).toBeNull();
    expect(setProblem("weight_reps", { weight: 135 })).toMatch(/reps/);
    expect(setProblem("weight_reps", { weight: -5, reps: 8 })).toMatch(/weight/);
    expect(setProblem("reps", { reps: 1.5 })).toMatch(/reps/);
    expect(setProblem("seconds", { seconds: 0 })).toMatch(/seconds/);
    expect(setProblem("cardio", { minutes: 20, distance: -1 })).toMatch(/distance/);
    expect(cleanSet("reps", { reps: 5, weight: 10 })).toEqual({ reps: 5 });
    expect(setText("weight_reps", { weight: 135, reps: 8 })).toBe("135 lb × 8");
    expect(setText("reps", { reps: 1 })).toBe("1 rep");
    expect(setText("cardio", { minutes: 20, distance: 1 })).toBe("20 min, 1 mile");
  });

  it("takes only https video links, and makes codes without look-alikes", () => {
    expect(videoLinkProblem("https://youtu.be/abc")).toBeNull();
    for (const bad of ["javascript:alert(1)", "http://youtu.be/abc", "youtube", "https://user:pw@example.com/x"]) expect(videoLinkProblem(bad), bad).not.toBeNull();
    expect(newFitnessCode(8, (n) => randomBytes(n))).toMatch(/^[2-9a-hj-km-np-z]{8}$/);
  });
});
