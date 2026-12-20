import { describe, expect, it } from "vitest";
import { EMPTY_HEALTH_HISTORY, EMPTY_SOAP, bodyMapProblem, healthHistoryProblems, validateSoap, type BodyMark } from "../src/index.js";

/** Body map marks, notes and drawing (owner, 2026-12-20). */
describe("body map", () => {
  it("accepts marks of each kind, with notes and spots on the drawing, and lines", () => {
    const marks: BodyMark[] = [
      { region: "upper_back", kind: "tension", note: "tight, better after" },
      { region: "neck_back", kind: "trigger", x: 165, y: 31 },
      { region: "lower_back", kind: "pain" },
      { region: "hand_r", kind: "numbness" },
    ];
    expect(bodyMapProblem(marks, [[[10, 10], [12, 14]]])).toBeNull();
    expect(validateSoap({ ...EMPTY_SOAP, marks, strokes: [[[0, 0], [220, 224]]] })).toBeNull();
    // Older notes have neither.
    expect(validateSoap(EMPTY_SOAP)).toBeNull();
  });

  it("refuses unknown areas and kinds, long notes, spots off the drawing and too much", () => {
    expect(bodyMapProblem([{ region: "tail", kind: "pain" }])).toBe("Unknown body area.");
    expect(bodyMapProblem([{ region: "chest", kind: "itchy" }])).toBe("Unknown kind of mark.");
    expect(bodyMapProblem([{ region: "chest", kind: "pain", note: "x".repeat(201) }])).toMatch(/up to 200/);
    expect(bodyMapProblem([{ region: "chest", kind: "pain", x: 300, y: 10 }])).toBe("A mark is off the drawing.");
    expect(bodyMapProblem([{ region: "chest", kind: "pain", x: 10 }])).toBe("A mark is off the drawing.");
    expect(bodyMapProblem(Array.from({ length: 61 }, () => ({ region: "chest", kind: "pain" })))).toMatch(/Up to 60/);
    expect(bodyMapProblem([], [[[0, -1]]])).toBe("A line is off the drawing.");
    expect(bodyMapProblem([], [Array.from({ length: 401 }, () => [1, 1])])).toMatch(/too long/);
    expect(bodyMapProblem([], Array.from({ length: 41 }, () => [[1, 1]]))).toMatch(/Up to 40/);
    expect(validateSoap({ ...EMPTY_SOAP, marks: [{ region: "chest", kind: "itchy" as "pain" }] })).toBe("Unknown kind of mark.");
  });

  it("the client marks only pain, tension and numbness on the health history", () => {
    const h = { ...EMPTY_HEALTH_HISTORY, dateOfBirth: "1990-01-01", emergencyName: "A", emergencyPhone: "555", pressure: "medium" as const, hadMassageBefore: true };
    expect(healthHistoryProblems({ ...h, painMarks: [{ region: "lower_back", kind: "pain" }, { region: "calf_l", kind: "numbness" }] }, "2026-12-20")).toEqual({});
    expect(healthHistoryProblems({ ...h, painMarks: [{ region: "lower_back", kind: "trigger" }] }, "2026-12-20").painMarks).toBe("Unknown kind of mark.");
  });
});
