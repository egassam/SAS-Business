import { describe, expect, it } from "vitest";
import {
  EMPTY_TRAINING_INTAKE, EMPTY_TRAINING_VISIT, SCREENING, cleanTrainingIntake, exerciseText, finishedVisit, goalLabels, looksLikeTraining, screeningFlags, setsNotDone, trainingIntakeProblems, visitFinishProblem,
  type TrainingIntake, type TrainingVisit,
} from "../src/index.js";

const today = "2026-12-23";
const no = Object.fromEntries(SCREENING.map((q) => [q.id, false]));
const form: TrainingIntake = { ...EMPTY_TRAINING_INTAKE, dateOfBirth: "1990-05-05", emergencyName: "Sam", emergencyPhone: "555-0100", goals: ["stronger"], experience: "new", activity: "some", screening: no };

describe("personal training forms", () => {
  it("guesses which services are personal training", () => {
    for (const n of ["Personal training session", "Personal trainer hour", "30-minute training session", "Partner training, 60 minutes", "Fitness assessment"]) expect(looksLikeTraining(n, null), n).toBe(true);
    for (const n of ["Swedish massage", "Staff training", "Dog training"]) expect(looksLikeTraining(n, null), n).toBe(false);
    expect(looksLikeTraining("Hour with Sam", "personal_training")).toBe(true);
  });

  it("asks for everything needed, and nothing that isn't", () => {
    expect(trainingIntakeProblems(form, today)).toEqual({});
    const p = trainingIntakeProblems(EMPTY_TRAINING_INTAKE, today);
    expect(Object.keys(p)).toEqual(["dateOfBirth", "emergencyName", "emergencyPhone", "goals", "experience", "activity", ...SCREENING.map((q) => `screening.${q.id}`)]);
    expect(trainingIntakeProblems({ ...form, goals: ["other"], targetDate: "2026-01-01" }, today)).toEqual({ goalDetails: expect.any(String), targetDate: expect.any(String) });
    expect(trainingIntakeProblems({ ...form, painMarks: [{ region: "nowhere", kind: "pain" }] }, today)).toHaveProperty("painMarks");
    expect(trainingIntakeProblems({ ...form, painMarks: [{ region: "nowhere", kind: "trigger" }] }, today)).toHaveProperty("painMarks");
  });

  it("a yes needs a few words and is shown to the trainer", () => {
    const yes = { ...form, screening: { ...no, chest_pain: true } };
    expect(trainingIntakeProblems(yes, today)).toEqual({ screeningDetails: expect.any(String) });
    expect(screeningFlags(yes)).toEqual(["Chest pain"]);
    const clean = cleanTrainingIntake({ ...yes, goals: ["sport", "lose_weight"], emergencyName: " Sam " });
    expect(clean).toMatchObject({ goals: ["lose_weight", "sport"], emergencyName: "Sam" });
    expect(goalLabels(clean)).toEqual(["Lose weight", "Train for a sport or event"]);
  });

  it("the visit form: only sets marked done count, and pain needs a place", () => {
    const set = (id: string, done: boolean, weight?: number) => ({ id, done, set: { weight, reps: 8 } });
    const v: TrainingVisit = { ...EMPTY_TRAINING_VISIT, exercises: [{ exerciseId: null, name: "Row", measure: "weight_reps", plan: "", sets: [set("a", true, 50), set("b", false, 55)] }, { exerciseId: null, name: "Squat", measure: "weight_reps", plan: "", sets: [set("c", false, 90)] }], painNote: "old", next: " More weight " };
    expect(visitFinishProblem(v)).toBeNull();
    expect(setsNotDone(v)).toBe(2);
    const f = finishedVisit(v);
    expect(f.exercises.map((e) => [e.name, exerciseText(e)])).toEqual([["Row", "50 lb × 8"]]);
    expect(f).toMatchObject({ painNote: "", next: "More weight" });
    expect(visitFinishProblem({ ...v, pain: true, painNote: "" })).toContain("where the pain was");
    expect(visitFinishProblem(EMPTY_TRAINING_VISIT)).toContain("Mark at least one set done");
    expect(visitFinishProblem({ ...EMPTY_TRAINING_VISIT, notes: "Talked about sleep" })).toBeNull();
    expect(visitFinishProblem({ ...v, body: { weight: 0 } })).toContain("Body weight");
    expect(visitFinishProblem({ ...v, exercises: [{ ...v.exercises[0]!, sets: [{ id: "a", done: true, set: { weight: 50 } }] }] })).toMatch(/^Row, set 1: /);
  });
});
