/**
 * Workout programs (owner, 2026-12-22): built by hand and reused, ready-made, or drafted by AI for a trainer to check.
 * The AI is told only the choices below and the business's exercise names: never anything about a client.
 */
import type { LoadArea, Measure } from "./fitness.js";

export interface ProgramItem {
  exerciseId: string;
  sets: number;
  /** Like "8 to 12 reps". */
  target: string;
  note: string;
}
export interface ProgramDay { name: string; items: ProgramItem[] }
export interface Program { name: string; about: string; days: ProgramDay[] }

export const PROGRAM_MAX_DAYS = 7;
export const PROGRAM_MAX_ITEMS = 20;

export const PROGRAM_GOALS = ["general", "strength", "muscle", "endurance"] as const;
export type ProgramGoal = (typeof PROGRAM_GOALS)[number];
export const PROGRAM_GOAL_LABELS: Record<ProgramGoal, string> = { general: "General fitness", strength: "Get stronger", muscle: "Build muscle", endurance: "Stamina" };
export const PROGRAM_LEVELS = ["new", "some", "experienced"] as const;
export type ProgramLevel = (typeof PROGRAM_LEVELS)[number];
export const PROGRAM_LEVEL_LABELS: Record<ProgramLevel, string> = { new: "New to working out", some: "Some experience", experienced: "Experienced" };

export interface ProgramAsk { goal: ProgramGoal; level: ProgramLevel; days: number; minutes: number }
export interface AskExercise { id: string; name: string; equipment: string; measure: Measure; areas: readonly LoadArea[] }

/** The day to do next: the one after the day most like their last workout. */
export function nextDay(days: readonly ProgramDay[], lastExerciseIds: readonly string[]): number {
  let best = -1;
  let most = 0;
  days.forEach((d, i) => {
    const n = d.items.filter((x) => lastExerciseIds.includes(x.exerciseId)).length;
    if (n > most) [best, most] = [i, n];
  });
  return best < 0 ? 0 : (best + 1) % days.length;
}

/** The day being done today (the one today's sets fit best), or the next one when nothing is logged yet today. */
export function dayFor(days: readonly ProgramDay[], today: readonly string[], before: readonly string[]): number {
  const next = nextDay(days, before);
  const score = (i: number) => days[i]!.items.filter((x) => today.includes(x.exerciseId)).length;
  let best = next;
  days.forEach((_, i) => {
    if (score(i) > score(best)) best = i;
  });
  return best;
}

const TARGETS: Record<ProgramGoal, { sets: Record<ProgramLevel, number>; reps: string }> = {
  general: { sets: { new: 2, some: 3, experienced: 3 }, reps: "10 to 12 reps" },
  strength: { sets: { new: 3, some: 4, experienced: 5 }, reps: "5 to 6 reps" },
  muscle: { sets: { new: 3, some: 3, experienced: 4 }, reps: "8 to 12 reps" },
  endurance: { sets: { new: 2, some: 3, experienced: 3 }, reps: "15 to 20 reps" },
};
const targetFor = (ask: ProgramAsk, m: Measure): { sets: number; target: string } => {
  if (m === "cardio") return { sets: 1, target: ask.goal === "endurance" ? "20 minutes" : "10 minutes" };
  const t = TARGETS[ask.goal];
  // Someone new does more reps with less weight, whatever the goal.
  return { sets: t.sets[ask.level], target: m === "seconds" ? "20 to 40 seconds" : ask.level === "new" && ask.goal === "strength" ? "8 to 10 reps" : t.reps };
};

const has = (e: AskExercise, ...a: LoadArea[]) => e.areas.some((x) => a.includes(x));
const KINDS: Array<(e: AskExercise) => boolean> = [
  (e) => e.measure !== "cardio" && has(e, "thighs", "hips", "knees"),
  (e) => e.measure !== "cardio" && has(e, "chest", "shoulders"),
  (e) => e.measure !== "cardio" && has(e, "upper_back"),
  (e) => e.measure !== "cardio" && has(e, "core"),
  (e) => e.measure === "cardio",
];

/** A sensible whole-body draft from the business's own list, when no AI is available. */
export function builtInProgram(ask: ProgramAsk, exercises: readonly AskExercise[]): Program {
  const each = Math.min(8, Math.max(3, Math.round(ask.minutes / 8)));
  const used = new Map<string, number>();
  const days: ProgramDay[] = [];
  for (let d = 0; d < ask.days; d++) {
    const items: ProgramItem[] = [];
    for (let k = 0; items.length < each && k < KINDS.length * 3; k++) {
      // The least used exercise of this kind, so the days differ.
      const pick = exercises
        .filter((e) => KINDS[k % KINDS.length]!(e) && !items.some((i) => i.exerciseId === e.id) && !(e.measure === "cardio" && k >= KINDS.length))
        .sort((a, b) => (used.get(a.id) ?? 0) - (used.get(b.id) ?? 0))[0];
      if (!pick) continue;
      used.set(pick.id, (used.get(pick.id) ?? 0) + 1);
      items.push({ exerciseId: pick.id, ...targetFor(ask, pick.measure), note: "" });
    }
    if (items.length) days.push({ name: `Day ${d + 1}`, items });
  }
  return { name: `${PROGRAM_GOAL_LABELS[ask.goal]}, ${ask.days} ${ask.days === 1 ? "day" : "days"} a week`, about: "", days };
}

export function programPrompt(ask: ProgramAsk, exercises: readonly AskExercise[]): string {
  return `You draft a workout program for a trainer at a gym, who checks and changes it before anyone uses it.
Reply with JSON only, no other text:
{"name":"<at most 60 characters>","about":"<one or two plain sentences: how to use it>","days":[{"name":"<like Day 1: Legs>","items":[{"n":<exercise number>,"sets":<1 to 6>,"target":"<like 8 to 12 reps, 30 seconds or 10 minutes>","note":"<one short tip, or empty>"}]}]}
Use only the numbered exercises. Balance the body across the week, and don't repeat an exercise in a day. For someone new,
keep it simple and not to exhaustion. No health claims, promises, medical advice, food advice or names of people.

Goal: ${PROGRAM_GOAL_LABELS[ask.goal]}. Level: ${PROGRAM_LEVEL_LABELS[ask.level]}. Days a week: ${ask.days}. Minutes a workout: ${ask.minutes}.
Exercises:
${exercises.map((e, i) => `${i + 1}. ${e.name}${e.equipment ? ` (${e.equipment})` : ""}`).join("\n")}`;
}

const text = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, max) : "");

/** Only what can be used from the AI's answer, or null. */
export function cleanProgramDraft(raw: unknown, ask: ProgramAsk, exercises: readonly AskExercise[]): Program | null {
  const r = raw as { name?: unknown; about?: unknown; days?: unknown } | null;
  if (!r || !Array.isArray(r.days)) return null;
  const days: ProgramDay[] = [];
  for (const d of r.days.slice(0, ask.days) as Array<{ name?: unknown; items?: unknown } | null>) {
    const items: ProgramItem[] = [];
    for (const i of (Array.isArray(d?.items) ? d.items : []) as Array<{ n?: unknown; sets?: unknown; target?: unknown; note?: unknown } | null>) {
      const e = exercises[Number(i?.n) - 1];
      if (!e || items.length >= PROGRAM_MAX_ITEMS || items.some((x) => x.exerciseId === e.id)) continue;
      const usual = targetFor(ask, e.measure);
      const sets = Math.round(Number(i?.sets));
      items.push({ exerciseId: e.id, sets: sets >= 1 && sets <= 10 ? sets : usual.sets, target: text(i?.target, 40) || usual.target, note: text(i?.note, 200) });
    }
    if (items.length) days.push({ name: text(d?.name, 40) || `Day ${days.length + 1}`, items });
  }
  // Fewer days than asked for isn't what the trainer asked for.
  return days.length === ask.days ? { name: text(r.name, 60) || builtInProgram(ask, exercises).name, about: text(r.about, 500), days } : null;
}

// ---- Ready-made programs, from the exercise list that comes with the app -------------------

type StarterItem = [key: string, sets: number, target: string];
export interface StarterProgram { key: string; name: string; about: string; days: Array<{ name: string; items: StarterItem[] }> }

export const STARTER_PROGRAMS: StarterProgram[] = [
  {
    key: "first_month", name: "First month, 2 days a week", about: "For anyone new to the gym. Pick a weight you could lift a few more times. Leave a day of rest between workouts.",
    days: [
      { name: "Day 1", items: [["bike", 1, "8 minutes"], ["leg_press", 2, "10 to 12 reps"], ["chest_press", 2, "10 to 12 reps"], ["seated_row", 2, "10 to 12 reps"], ["plank", 2, "20 seconds"]] },
      { name: "Day 2", items: [["treadmill", 1, "8 minutes"], ["leg_curl", 2, "10 to 12 reps"], ["shoulder_press", 2, "10 to 12 reps"], ["lat_pulldown", 2, "10 to 12 reps"], ["glute_bridge", 2, "12 reps"]] },
    ],
  },
  {
    key: "whole_body", name: "Whole body, 3 days a week", about: "When a weight feels easy for every set, go up a little next time. Leave a day of rest between workouts.",
    days: [
      { name: "Day A", items: [["goblet_squat", 3, "8 to 12 reps"], ["dumbbell_bench", 3, "8 to 12 reps"], ["seated_row", 3, "8 to 12 reps"], ["plank", 3, "30 seconds"]] },
      { name: "Day B", items: [["romanian_deadlift", 3, "8 to 12 reps"], ["shoulder_press", 3, "8 to 12 reps"], ["lat_pulldown", 3, "8 to 12 reps"], ["crunch", 3, "12 reps"]] },
      { name: "Day C", items: [["leg_press", 3, "10 to 12 reps"], ["chest_press", 3, "8 to 12 reps"], ["dumbbell_row", 3, "8 to 12 reps"], ["calf_raise", 3, "12 to 15 reps"]] },
    ],
  },
  {
    key: "upper_lower", name: "Upper and lower body, 4 days a week", about: "For people who already work out. Two days in a row, a day of rest, then two more.",
    days: [
      { name: "Upper 1", items: [["dumbbell_bench", 4, "6 to 8 reps"], ["seated_row", 4, "6 to 8 reps"], ["shoulder_press", 3, "8 to 10 reps"], ["bicep_curl", 3, "10 to 12 reps"]] },
      { name: "Lower 1", items: [["leg_press", 4, "6 to 8 reps"], ["leg_curl", 3, "8 to 10 reps"], ["calf_raise", 3, "12 to 15 reps"], ["plank", 3, "40 seconds"]] },
      { name: "Upper 2", items: [["chest_press", 3, "8 to 12 reps"], ["lat_pulldown", 3, "8 to 12 reps"], ["dumbbell_row", 3, "8 to 12 reps"], ["triceps_pushdown", 3, "10 to 12 reps"]] },
      { name: "Lower 2", items: [["goblet_squat", 3, "8 to 12 reps"], ["romanian_deadlift", 3, "8 to 12 reps"], ["hip_abduction", 3, "12 reps"], ["crunch", 3, "15 reps"]] },
    ],
  },
  {
    key: "no_equipment", name: "No equipment, 3 days a week", about: "At home or on the road. Rest about a minute between sets.",
    days: [
      { name: "Day 1", items: [["push_up", 3, "as many as you can with good form"], ["lunge", 3, "10 reps each side"], ["plank", 3, "30 seconds"]] },
      { name: "Day 2", items: [["glute_bridge", 3, "15 reps"], ["crunch", 3, "15 reps"], ["push_up", 3, "as many as you can with good form"]] },
      { name: "Day 3", items: [["lunge", 3, "12 reps each side"], ["glute_bridge", 3, "15 reps"], ["plank", 3, "40 seconds"]] },
    ],
  },
];
