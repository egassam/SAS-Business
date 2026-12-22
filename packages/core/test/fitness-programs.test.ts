import { describe, expect, it } from "vitest";
import { STARTER_EXERCISES, STARTER_PROGRAMS, builtInProgram, cleanProgramDraft, dayFor, nextDay, programPrompt, type ProgramAsk } from "../src/index.js";

const list = STARTER_EXERCISES.map((e) => ({ id: e.key, name: e.name, equipment: e.equipment, measure: e.measure, areas: e.areas }));
const day = (...ids: string[]) => ({ name: "", items: ids.map((exerciseId) => ({ exerciseId, sets: 3, target: "", note: "" })) });

describe("workout programs", () => {
  it("ready-made programs use only the app's exercises", () => {
    const keys = STARTER_EXERCISES.map((e) => e.key);
    for (const p of STARTER_PROGRAMS) for (const d of p.days) {
      for (const [k, sets, target] of d.items) {
        expect(keys, p.key).toContain(k);
        expect(sets).toBeGreaterThan(0);
        expect(target.length).toBeLessThanOrEqual(40);
      }
      expect(new Set(d.items.map(([k]) => k)).size).toBe(d.items.length);
    }
  });

  it("knows which day is next, and which is being done", () => {
    const days = [day("a", "b"), day("c", "d"), day("a", "e")];
    expect(nextDay(days, [])).toBe(0);
    expect(nextDay(days, ["a", "b"])).toBe(1);
    expect(nextDay(days, ["a", "e"])).toBe(0);
    expect(dayFor(days, [], ["a", "b"])).toBe(1);
    expect(dayFor(days, ["c"], ["a", "b"])).toBe(1);
    expect(dayFor(days, ["a", "e"], ["a", "b"])).toBe(2);
  });

  it("drafts every size without AI, each day different exercises within the day", () => {
    for (const days of [1, 3, 6]) for (const minutes of [20, 45, 90]) {
      const p = builtInProgram({ goal: "strength", level: "new", days, minutes }, list);
      expect(p.days).toHaveLength(days);
      for (const d of p.days) {
        expect(d.items.length).toBeGreaterThanOrEqual(3);
        expect(new Set(d.items.map((i) => i.exerciseId)).size).toBe(d.items.length);
      }
    }
    expect(builtInProgram({ goal: "general", level: "new", days: 2, minutes: 30 }, []).days).toEqual([]);
  });

  it("keeps only what can be used from the AI's answer", () => {
    const ask: ProgramAsk = { goal: "muscle", level: "some", days: 1, minutes: 45 };
    expect(programPrompt(ask, list)).toContain("1. Leg press (Machine)");
    const p = cleanProgramDraft({ name: "Go", days: [{ items: [{ n: 1, sets: 99, target: "x".repeat(90) }, { n: 1 }, { n: 500 }, null] }, { items: [] }] }, ask, list)!;
    expect(p.days).toHaveLength(1);
    expect(p.days[0]!.items).toEqual([{ exerciseId: "leg_press", sets: 3, target: "x".repeat(40), note: "" }]);
    for (const bad of [null, {}, { days: "no" }, { days: [] }, { days: [{ items: [{ n: 900 }] }] }]) expect(cleanProgramDraft(bad, ask, list)).toBeNull();
  });
});
