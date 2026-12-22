/** Workouts, part 3 (owner, 2026-12-22): personal bests, goals, body measurements and progress photos. */
import { setText, type Measure, type SetEntry } from "./fitness.js";

interface DoneSet { exerciseId: string; name: string; measure: Measure; day: string; set: SetEntry }

/** Whether `a` beats `b`: more weight (then more reps), more reps, longer, or farther (then longer). */
export function beats(measure: Measure, a: SetEntry, b: SetEntry): boolean {
  const pair = (s: SetEntry): [number, number] =>
    measure === "weight_reps" ? [s.weight ?? 0, s.reps ?? 0] : measure === "reps" ? [s.reps ?? 0, 0] : measure === "seconds" ? [s.seconds ?? 0, 0] : [s.distance ?? 0, s.minutes ?? 0];
  const [a1, a2] = pair(a);
  const [b1, b2] = pair(b);
  return a1 > b1 || (a1 === b1 && a2 > b2);
}

export interface Best {
  exerciseId: string;
  name: string;
  measure: Measure;
  set: SetEntry;
  day: string;
  /** The best number of each day, oldest first, for the chart. `unit` says of what. */
  points: Array<{ day: string; value: number }>;
  unit: string;
}

/** Each exercise's best set and how it went day by day, the most recently done first. `sets` newest first. */
export function bestsOf(sets: readonly DoneSet[]): Best[] {
  const by = new Map<string, DoneSet[]>();
  for (const s of sets) by.set(s.exerciseId, [...(by.get(s.exerciseId) ?? []), s]);
  return [...by.values()].map((list) => {
    const { measure } = list[0]!;
    // Oldest first, so the day a best was first reached is the one kept.
    const old = [...list].sort((a, b) => a.day.localeCompare(b.day));
    let best = old[0]!;
    for (const s of old) if (beats(measure, s.set, best.set)) best = s;
    // Cardio is charted by distance when it's ever written down, else by minutes.
    const far = measure === "cardio" && list.some((s) => s.set.distance);
    const value = (s: SetEntry) => (measure === "weight_reps" ? s.weight : measure === "reps" ? s.reps : measure === "seconds" ? s.seconds : far ? s.distance : s.minutes) ?? 0;
    const days = new Map<string, number>();
    for (const s of old) days.set(s.day, Math.max(days.get(s.day) ?? 0, value(s.set)));
    return {
      exerciseId: best.exerciseId, name: best.name, measure, set: best.set, day: best.day,
      points: [...days].map(([day, v]) => ({ day, value: v })),
      unit: measure === "weight_reps" ? "lb" : measure === "reps" ? "reps" : measure === "seconds" ? "seconds" : far ? "miles" : "minutes",
    };
  });
}

// ---- Body measurements ----------------------------------------------------------------------

export const BODY_MEASURES = ["weight", "chest", "waist", "hips", "arm", "thigh"] as const;
export type BodyMeasure = (typeof BODY_MEASURES)[number];
export const BODY_MEASURE_LABELS: Record<BodyMeasure, string> = { weight: "Body weight", chest: "Chest", waist: "Waist", hips: "Hips", arm: "Upper arm", thigh: "Thigh" };
export const bodyUnit = (m: BodyMeasure) => (m === "weight" ? "lb" : "in");
export type BodyEntry = Partial<Record<BodyMeasure, number>>;

export function bodyProblem(e: BodyEntry): string | null {
  const given = BODY_MEASURES.filter((m) => e[m] !== undefined);
  if (!given.length) return "Enter at least one number.";
  for (const m of given) {
    const max = m === "weight" ? 1500 : 150;
    const v = e[m]!;
    if (!Number.isFinite(v) || v < 1 || v > max) return `${BODY_MEASURE_LABELS[m]} is from 1 to ${max.toLocaleString("en-US")} ${m === "weight" ? "pounds" : "inches"}.`;
  }
  return null;
}
export const bodyText = (e: BodyEntry): string => BODY_MEASURES.filter((m) => e[m] !== undefined).map((m) => `${BODY_MEASURE_LABELS[m]} ${e[m]} ${bodyUnit(m)}`).join(", ");

// ---- Goals --------------------------------------------------------------------------------------

export type Goal = { kind: "own"; text: string; by: string | null } | { kind: "lift"; exerciseId: string; name: string; weight: number; by: string | null };
export const goalText = (g: Goal): string => (g.kind === "own" ? g.text : `${g.name}: ${g.weight} lb`);
/** For a lift: how far along, 0 to 100, from the best so far. */
export function goalPercent(g: Goal, bests: readonly Best[]): number | null {
  if (g.kind !== "lift") return null;
  const now = bests.find((b) => b.exerciseId === g.exerciseId)?.set.weight ?? 0;
  return Math.min(100, Math.floor((now / g.weight) * 100));
}

export const bestText = (b: Best): string => setText(b.measure, b.set);
/** How long a former member's workouts are kept, to look at and download. */
export const WORKOUT_KEEP_DAYS = 365;
