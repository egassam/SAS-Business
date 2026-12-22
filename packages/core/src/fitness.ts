/**
 * Workouts for gym members and trainers' clients (owner, 2026-12-22: "I do not want to copy it. I want to make the
 * idea better"). A QR code on each machine opens how to use it, what the person did last time, and a place to log
 * sets. "This hurts" offers a swap the business approved that doesn't load the sore area. See docs/FITNESS_PLAN.md.
 */
import { BODY_REGIONS } from "./soap.js";

/** What is written down for a set of this exercise. */
export const MEASURES = ["weight_reps", "reps", "seconds", "cardio"] as const;
export type Measure = (typeof MEASURES)[number];
export const MEASURE_LABELS: Record<Measure, string> = {
  weight_reps: "Weight and reps",
  reps: "Reps only",
  seconds: "Time held (seconds)",
  cardio: "Minutes and distance",
};

/** Parts of the body an exercise puts load on. Used to leave out swaps that would load a sore spot. */
export const LOAD_AREAS = ["neck", "shoulders", "arms", "chest", "upper_back", "lower_back", "core", "hips", "thighs", "knees", "lower_legs"] as const;
export type LoadArea = (typeof LOAD_AREAS)[number];
export const LOAD_AREA_LABELS: Record<LoadArea, string> = {
  neck: "Neck", shoulders: "Shoulders", arms: "Arms, elbows and wrists", chest: "Chest", upper_back: "Upper and mid back", lower_back: "Lower back",
  core: "Stomach", hips: "Hips and glutes", thighs: "Thighs and hamstrings", knees: "Knees", lower_legs: "Lower legs and ankles",
};

const REGION_AREAS: Array<[RegExp, LoadArea[]]> = [
  [/^(head|neck_front|neck_back)$/, ["neck"]],
  [/^shoulder_/, ["shoulders"]],
  [/^(arm|hand)_/, ["arms"]],
  [/^chest$/, ["chest"]],
  [/^abdomen$/, ["core"]],
  [/^(upper_back|mid_back)$/, ["upper_back"]],
  [/^lower_back$/, ["lower_back"]],
  [/^(hip|glute)_/, ["hips"]],
  [/^(thigh_front|hamstring)_/, ["thighs"]],
  [/^knee_/, ["knees"]],
  [/^(shin|calf|foot)_/, ["lower_legs"]],
];
/** The load areas a spot on the body map belongs to. */
export const areasForRegion = (region: string): LoadArea[] => REGION_AREAS.find(([re]) => re.test(region))?.[1] ?? [];
export const isBodyRegion = (id: string): boolean => BODY_REGIONS.some((r) => r.id === id);

/** The approved swaps that don't load the sore spot, in the business's order. */
export function swapsFor<T extends { areas: readonly string[] }>(swaps: readonly T[], region: string): T[] {
  const sore = areasForRegion(region);
  return swaps.filter((s) => !s.areas.some((a) => (sore as string[]).includes(a)));
}

/** Always shown first, whatever the swap. */
export const HURTS_ADVICE = "Stop this exercise now. If the pain is strong, or you have chest pain, trouble breathing or feel faint, get medical help right away.";

export interface SetEntry {
  /** Pounds. */
  weight?: number;
  reps?: number;
  seconds?: number;
  minutes?: number;
  /** Miles. */
  distance?: number;
}

const num = (v: unknown, min: number, max: number, whole: boolean) => typeof v === "number" && Number.isFinite(v) && v >= min && v <= max && (!whole || Number.isInteger(v));

/** What is wrong with a set, or null. */
export function setProblem(measure: Measure, s: SetEntry): string | null {
  if (measure === "weight_reps") {
    if (!num(s.weight, 0, 2000, false)) return "Enter the weight, from 0 to 2,000 pounds.";
    if (!num(s.reps, 1, 1000, true)) return "Enter the reps, from 1 to 1,000.";
  }
  if (measure === "reps" && !num(s.reps, 1, 1000, true)) return "Enter the reps, from 1 to 1,000.";
  if (measure === "seconds" && !num(s.seconds, 1, 7200, true)) return "Enter the seconds, from 1 to 7,200.";
  if (measure === "cardio") {
    if (!num(s.minutes, 0.1, 1440, false)) return "Enter the minutes.";
    if (s.distance !== undefined && !num(s.distance, 0, 500, false)) return "Enter the distance in miles, from 0 to 500.";
  }
  return null;
}

/** Only the parts this exercise uses, so nothing else is ever stored. */
export function cleanSet(measure: Measure, s: SetEntry): SetEntry {
  if (measure === "weight_reps") return { weight: s.weight, reps: s.reps };
  if (measure === "reps") return { reps: s.reps };
  if (measure === "seconds") return { seconds: s.seconds };
  return { minutes: s.minutes, ...(s.distance === undefined ? {} : { distance: s.distance }) };
}

/** "135 lb × 8", "12 reps", "45 seconds", "20 min, 2 miles". */
export function setText(measure: Measure, s: SetEntry): string {
  if (measure === "weight_reps") return `${s.weight} lb × ${s.reps}`;
  if (measure === "reps") return s.reps === 1 ? "1 rep" : `${s.reps} reps`;
  if (measure === "seconds") return s.seconds === 1 ? "1 second" : `${s.seconds} seconds`;
  return `${s.minutes} min${s.distance ? `, ${s.distance} ${s.distance === 1 ? "mile" : "miles"}` : ""}`;
}

/** A video link that may be saved: any https address. Opened in a new tab, never embedded (embedding would tell the video site who is looking). */
export function videoLinkProblem(url: string): string | null {
  try {
    const u = new URL(url);
    if (u.protocol === "https:" && u.hostname.includes(".") && !u.username && !u.password) return null;
  } catch {
    // Not an address.
  }
  return "Paste the video's whole address, starting with https://";
}

/** The letters in a gym's and a machine's address (no look-alikes, so they can be typed off a sign). */
const CODE_LETTERS = "23456789abcdefghjkmnpqrstuvwxyz";
export function newFitnessCode(length: number, randomBytes: (n: number) => Uint8Array): string {
  let out = "";
  while (out.length < length) for (const b of randomBytes(length * 2)) if (b < 248 && out.length < length) out += CODE_LETTERS[b % 31]!;
  return out;
}

// ---- The exercise list that comes with the app -----------------------------------------

export interface StarterExercise {
  key: string;
  name: string;
  equipment: string;
  measure: Measure;
  areas: LoadArea[];
  howTo: string;
  /** Keys of exercises that can stand in for it. */
  swaps: string[];
}

const steps = (...s: string[]) => s.join("\n");

export const STARTER_EXERCISES: StarterExercise[] = [
  { key: "leg_press", name: "Leg press", equipment: "Machine", measure: "weight_reps", areas: ["thighs", "knees", "hips"], swaps: ["glute_bridge", "leg_curl", "seated_row", "chest_press"], howTo: steps("Sit with your back and hips flat on the pad.", "Put your feet shoulder-width apart on the plate.", "Bend your knees until they are at about a right angle.", "Push through your heels. Don't lock your knees at the top.") },
  { key: "leg_extension", name: "Leg extension", equipment: "Machine", measure: "weight_reps", areas: ["thighs", "knees"], swaps: ["glute_bridge", "hip_abduction", "chest_press"], howTo: steps("Line your knees up with the machine's hinge.", "Set the pad just above your ankles.", "Straighten your legs slowly, then lower slowly.") },
  { key: "leg_curl", name: "Leg curl", equipment: "Machine", measure: "weight_reps", areas: ["thighs"], swaps: ["glute_bridge", "hip_abduction", "calf_raise"], howTo: steps("Line your knees up with the machine's hinge.", "Set the pad just above your heels.", "Curl your heels toward you, then let them back slowly.") },
  { key: "hip_abduction", name: "Hip abduction", equipment: "Machine", measure: "weight_reps", areas: ["hips"], swaps: ["leg_curl", "calf_raise", "seated_row"], howTo: steps("Sit tall with the pads on the outside of your knees.", "Push your knees apart, pause, then come back slowly.") },
  { key: "calf_raise", name: "Calf raise", equipment: "Machine", measure: "weight_reps", areas: ["lower_legs"], swaps: ["leg_curl", "hip_abduction", "leg_extension"], howTo: steps("Stand with the balls of your feet on the step.", "Rise up on your toes, pause, then lower your heels slowly.") },
  { key: "chest_press", name: "Chest press", equipment: "Machine", measure: "weight_reps", areas: ["chest", "shoulders", "arms"], swaps: ["seated_row", "leg_press", "plank", "bike"], howTo: steps("Set the seat so the handles are level with the middle of your chest.", "Keep your back on the pad and your shoulders down.", "Push out, then come back slowly.") },
  { key: "shoulder_press", name: "Shoulder press", equipment: "Machine", measure: "weight_reps", areas: ["shoulders", "arms", "neck"], swaps: ["seated_row", "chest_press", "leg_press", "bike"], howTo: steps("Set the seat so the handles are level with your shoulders.", "Keep your back on the pad.", "Push up without locking your elbows, then lower slowly.") },
  { key: "lat_pulldown", name: "Lat pulldown", equipment: "Machine", measure: "weight_reps", areas: ["upper_back", "shoulders", "arms"], swaps: ["seated_row", "leg_press", "glute_bridge", "bike"], howTo: steps("Set the knee pad so your legs stay down.", "Hold the bar a little wider than your shoulders.", "Pull it to the top of your chest, never behind your neck.", "Let it up slowly.") },
  { key: "seated_row", name: "Seated row", equipment: "Machine", measure: "weight_reps", areas: ["upper_back", "arms"], swaps: ["chest_press", "leg_press", "glute_bridge", "bike"], howTo: steps("Sit tall with your chest up.", "Pull the handles to your ribs and squeeze your shoulder blades together.", "Let them back slowly without rounding your back.") },
  { key: "bicep_curl", name: "Bicep curl", equipment: "Dumbbells", measure: "weight_reps", areas: ["arms"], swaps: ["leg_press", "glute_bridge", "crunch"], howTo: steps("Stand tall with your elbows by your sides.", "Curl the weights up without swinging.", "Lower them slowly.") },
  { key: "triceps_pushdown", name: "Triceps pushdown", equipment: "Cable", measure: "weight_reps", areas: ["arms"], swaps: ["leg_press", "glute_bridge", "crunch"], howTo: steps("Hold the bar with your elbows by your sides.", "Push down until your arms are straight.", "Let it up slowly. Only your forearms move.") },
  { key: "goblet_squat", name: "Goblet squat", equipment: "Dumbbell", measure: "weight_reps", areas: ["thighs", "knees", "hips", "lower_back"], swaps: ["glute_bridge", "leg_curl", "chest_press"], howTo: steps("Hold one dumbbell against your chest.", "Stand with your feet shoulder-width apart.", "Sit back and down with your chest up.", "Push through your heels to stand.") },
  { key: "romanian_deadlift", name: "Romanian deadlift", equipment: "Dumbbells", measure: "weight_reps", areas: ["lower_back", "thighs", "hips"], swaps: ["leg_curl", "leg_extension", "chest_press", "seated_row"], howTo: steps("Hold the weights in front of your thighs, knees soft.", "Push your hips back and keep your back flat.", "Lower until you feel your hamstrings stretch.", "Push your hips forward to stand.") },
  { key: "dumbbell_bench", name: "Dumbbell bench press", equipment: "Dumbbells and bench", measure: "weight_reps", areas: ["chest", "shoulders", "arms"], swaps: ["seated_row", "leg_press", "bike"], howTo: steps("Lie on the bench with your feet flat on the floor.", "Start with the weights beside your chest.", "Press up, then lower slowly.") },
  { key: "dumbbell_row", name: "Dumbbell row", equipment: "Dumbbell and bench", measure: "weight_reps", areas: ["upper_back", "arms", "lower_back"], swaps: ["chest_press", "leg_press", "glute_bridge"], howTo: steps("Put one hand and knee on the bench, back flat.", "Pull the weight toward your hip.", "Lower it slowly. Do both sides.") },
  { key: "push_up", name: "Push-up", equipment: "None", measure: "reps", areas: ["chest", "shoulders", "arms", "core"], swaps: ["glute_bridge", "bike", "leg_press"], howTo: steps("Put your hands a little wider than your shoulders.", "Keep a straight line from head to heels, or from head to knees to make it easier.", "Lower your chest, then push up.") },
  { key: "glute_bridge", name: "Glute bridge", equipment: "None", measure: "reps", areas: ["hips"], swaps: ["calf_raise", "seated_row", "chest_press"], howTo: steps("Lie on your back with your knees bent and feet flat.", "Lift your hips until your body is straight from shoulders to knees.", "Squeeze, then lower slowly.") },
  { key: "lunge", name: "Lunge", equipment: "None", measure: "reps", areas: ["thighs", "knees", "hips"], swaps: ["leg_curl", "calf_raise", "seated_row"], howTo: steps("Step forward and lower until both knees are bent.", "Keep your front knee over your foot.", "Push back to standing. Count each leg.") },
  { key: "crunch", name: "Crunch", equipment: "None", measure: "reps", areas: ["core", "neck"], swaps: ["glute_bridge", "leg_press", "bike"], howTo: steps("Lie on your back with your knees bent.", "Lift your shoulders off the floor without pulling on your neck.", "Lower slowly.") },
  { key: "plank", name: "Plank", equipment: "None", measure: "seconds", areas: ["core", "shoulders", "lower_back"], swaps: ["glute_bridge", "leg_press", "bike"], howTo: steps("Rest on your forearms and toes, or on your knees to make it easier.", "Keep your body in a straight line.", "Hold, and keep breathing.") },
  { key: "treadmill", name: "Treadmill", equipment: "Cardio machine", measure: "cardio", areas: ["knees", "lower_legs", "hips"], swaps: ["bike", "rower"], howTo: steps("Clip the safety key to your clothes.", "Start standing on the sides, then step on slowly.", "Raise the speed a little at a time.") },
  { key: "bike", name: "Exercise bike", equipment: "Cardio machine", measure: "cardio", areas: ["knees", "thighs"], swaps: ["treadmill", "rower"], howTo: steps("Set the seat level with your hip when you stand beside it.", "Your knee should stay a little bent at the bottom.", "Start easy for a few minutes.") },
  { key: "elliptical", name: "Elliptical", equipment: "Cardio machine", measure: "cardio", areas: ["hips", "thighs", "shoulders"], swaps: ["bike", "treadmill"], howTo: steps("Step on holding the still handles.", "Stand tall and keep your whole foot on the pedal.", "Push and pull with your arms too.") },
  { key: "rower", name: "Rowing machine", equipment: "Cardio machine", measure: "cardio", areas: ["upper_back", "lower_back", "arms", "thighs"], swaps: ["treadmill", "elliptical"], howTo: steps("Strap your feet in and sit tall.", "Push with your legs first, then lean back a little, then pull to your ribs.", "Go back in the opposite order.") },
];
