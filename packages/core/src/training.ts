/**
 * Personal training forms (owner, 2026-12-23): "We need a separate intake form for personal training and a different form
 * for the trainer to fill out after each visit." The client's intake (goals, a health screening, injuries on a body map)
 * and the trainer's form for one visit. All of it is health information: stored encrypted, never in logs or emails.
 */
import { birthDateProblem } from "./age.js";
import { setProblem, setText, type Measure, type SetEntry } from "./fitness.js";
import { bodyProblem, type BodyEntry } from "./fitness-progress.js";
import { bodyMapProblem, type BodyMark, type MarkKind } from "./soap.js";

/** Whether a service is most likely personal training: the box on the Services screen starts ticked. */
export const looksLikeTraining = (name: string, specialty: string | null | undefined): boolean =>
  specialty === "personal_training" || /\b(personal train(ing|er)|training (session|visit)|partner training|strength training|fitness (assessment|training))\b/i.test(name);

// ---- The client's intake form ------------------------------------------------------------

export const TRAINING_GOALS = [
  { id: "lose_weight", label: "Lose weight" },
  { id: "stronger", label: "Get stronger" },
  { id: "recover", label: "Recover from an injury" },
  { id: "sport", label: "Train for a sport or event" },
  { id: "health", label: "Feel better and stay healthy" },
  { id: "other", label: "Something else" },
] as const;
export const TRAINING_EXPERIENCE = [
  { id: "new", label: "New to it" },
  { id: "some", label: "Some" },
  { id: "regular", label: "I train regularly" },
] as const;
export const ACTIVITY_LEVELS = [
  { id: "none", label: "Hardly at all" },
  { id: "some", label: "1 or 2 days a week" },
  { id: "often", label: "3 or 4 days a week" },
  { id: "daily", label: "5 days a week or more" },
] as const;

/** The health screening: every question needs a yes or no. A yes is shown to the trainer (`flag`), and doesn't stop the visit. */
export const SCREENING = [
  { id: "heart", question: "Has a doctor ever told you that you have a heart condition or high blood pressure?", flag: "Heart condition or high blood pressure" },
  { id: "chest_pain", question: "Do you get chest pain, at rest or when you're active?", flag: "Chest pain" },
  { id: "dizziness", question: "Do you get dizzy, faint or lose your balance?", flag: "Dizziness, fainting or loss of balance" },
  { id: "joints", question: "Do you have a bone, joint or muscle problem that exercise could make worse?", flag: "Bone, joint or muscle problem" },
  { id: "medicines", question: "Do you take medicine for your heart, blood pressure or another long-term condition?", flag: "Takes medicine for a long-term condition" },
  { id: "doctor_limits", question: "Has a doctor told you to limit exercise, or to exercise only with supervision?", flag: "A doctor set limits on exercise" },
] as const;
export type ScreeningId = (typeof SCREENING)[number]["id"];

/** What a client can mark on the training form's body map. */
export const TRAINING_MARK_KINDS: readonly MarkKind[] = ["pain", "injury", "surgery", "numbness"];

export interface TrainingIntake {
  dateOfBirth: string;
  emergencyName: string;
  emergencyPhone: string;
  goals: string[];
  goalDetails: string;
  /** YYYY-MM-DD, or "". */
  targetDate: string;
  experience: string;
  pastTraining: string;
  activity: string;
  screening: Partial<Record<ScreeningId, boolean>>;
  screeningDetails: string;
  medications: string;
  injuries: string;
  painMarks: BodyMark[];
  other: string;
}
export const EMPTY_TRAINING_INTAKE: TrainingIntake = {
  dateOfBirth: "", emergencyName: "", emergencyPhone: "", goals: [], goalDetails: "", targetDate: "", experience: "", pastTraining: "", activity: "", screening: {}, screeningDetails: "", medications: "",
  injuries: "", painMarks: [], other: "",
};

const TEXT = 2000;
const has = (list: ReadonlyArray<{ id: string }>, id: string) => list.some((x) => x.id === id);

/** Problems by field, in the client's words, in the order of the form. Empty when it can be signed. */
export function trainingIntakeProblems(f: TrainingIntake, today: string): Record<string, string> {
  const p: Record<string, string> = {};
  const dob = birthDateProblem(f.dateOfBirth, today);
  if (dob) p.dateOfBirth = dob;
  if (!f.emergencyName.trim()) p.emergencyName = "Enter an emergency contact's name.";
  if (!f.emergencyPhone.trim()) p.emergencyPhone = "Enter an emergency contact's phone number.";
  if (!f.goals.length || f.goals.some((g) => !has(TRAINING_GOALS, g))) p.goals = "Choose at least one goal.";
  else if (f.goals.includes("other") && !f.goalDetails.trim()) p.goalDetails = "Tell us what you want from training.";
  if (f.targetDate && (!/^\d{4}-\d{2}-\d{2}$/.test(f.targetDate) || Number.isNaN(Date.parse(`${f.targetDate}T00:00:00Z`)) || f.targetDate < today)) p.targetDate = "Choose a date from today on, or leave it empty.";
  if (!has(TRAINING_EXPERIENCE, f.experience)) p.experience = "Choose how much training you've done.";
  if (!has(ACTIVITY_LEVELS, f.activity)) p.activity = "Choose how active you are now.";
  for (const q of SCREENING) if (typeof f.screening[q.id] !== "boolean") p[`screening.${q.id}`] = `Answer yes or no: ${q.question}`;
  if (screeningFlags(f).length && !f.screeningDetails.trim()) p.screeningDetails = "Tell us a little about each yes.";
  for (const [k, max] of [["emergencyName", 120], ["emergencyPhone", 40], ["goalDetails", TEXT], ["pastTraining", TEXT], ["screeningDetails", TEXT], ["medications", TEXT], ["injuries", TEXT], ["other", TEXT]] as const)
    if (f[k].length > max) p[k] = `Keep this under ${max} characters.`;
  const map = bodyMapProblem(f.painMarks, [], TRAINING_MARK_KINDS);
  if (map) p.painMarks = map;
  return p;
}

/** The answers the trainer should look at first. */
export const screeningFlags = (f: Pick<TrainingIntake, "screening">): string[] => SCREENING.filter((q) => f.screening[q.id] === true).map((q) => q.flag);

export function cleanTrainingIntake(f: TrainingIntake): TrainingIntake {
  const t = (s: string) => s.trim();
  return {
    dateOfBirth: f.dateOfBirth, emergencyName: t(f.emergencyName), emergencyPhone: t(f.emergencyPhone), goals: TRAINING_GOALS.map((g) => g.id).filter((g) => f.goals.includes(g)), goalDetails: t(f.goalDetails),
    targetDate: f.targetDate, experience: f.experience, pastTraining: t(f.pastTraining), activity: f.activity, screening: Object.fromEntries(SCREENING.map((q) => [q.id, f.screening[q.id] === true])),
    screeningDetails: t(f.screeningDetails), medications: t(f.medications), injuries: t(f.injuries),
    painMarks: f.painMarks.map((m) => ({ region: m.region, kind: m.kind, ...(m.x !== undefined && m.y !== undefined ? { x: Math.round(m.x * 10) / 10, y: Math.round(m.y * 10) / 10 } : {}) })), other: t(f.other),
  };
}
export const goalLabels = (f: Pick<TrainingIntake, "goals">): string[] => TRAINING_GOALS.filter((g) => f.goals.includes(g.id)).map((g) => g.label);

// ---- The trainer's form after each visit ---------------------------------------------------

export const ENERGY_LABELS = ["Very low", "Low", "OK", "Good", "Great"] as const;
export const FORM_LABELS = ["Needs work", "Getting there", "Good"] as const;
export const VISIT_MAX_EXERCISES = 30;
export const VISIT_MAX_SETS = 20;
const LONG = 5000;

export interface VisitSet {
  id: string;
  /** Numbers start with last time's: only sets marked done count. */
  done: boolean;
  set: SetEntry;
}
export interface VisitExercise {
  /** From the business's exercise list, or null for one typed on the form (kept on the form only). */
  exerciseId: string | null;
  name: string;
  measure: Measure;
  /** What their program says, such as "3 sets of 10 reps". */
  plan: string;
  sets: VisitSet[];
}
export interface TrainingVisit {
  exercises: VisitExercise[];
  /** 1 to 5 (ENERGY_LABELS). */
  energy: number | null;
  /** 1 (very easy) to 10 (as hard as they can). */
  effort: number | null;
  /** 1 to 3 (FORM_LABELS). */
  form: number | null;
  pain: boolean | null;
  painMarks: BodyMark[];
  painNote: string;
  /** The client sees these two. */
  next: string;
  homework: string;
  body: BodyEntry;
  /** The trainer confirmed they're 18 or older (asked only when there's no date of birth on file). */
  adult: boolean;
  notes: string;
}
export const EMPTY_TRAINING_VISIT: TrainingVisit = { exercises: [], energy: null, effort: null, form: null, pain: null, painMarks: [], painNote: "", next: "", homework: "", body: {}, adult: false, notes: "" };

/** What can't be saved, even in a draft. */
export function visitDraftProblem(v: TrainingVisit): string | null {
  if (v.exercises.length > VISIT_MAX_EXERCISES) return `Add up to ${VISIT_MAX_EXERCISES} exercises.`;
  if (v.exercises.some((e) => e.sets.length > VISIT_MAX_SETS)) return `Add up to ${VISIT_MAX_SETS} sets to an exercise.`;
  if ([v.painNote, v.next, v.homework, v.notes].some((t) => t.length > LONG)) return `Keep each box under ${LONG} characters.`;
  return bodyMapProblem(v.painMarks, [], ["pain"]);
}
const hasBody = (v: TrainingVisit) => Object.values(v.body).some((x) => x !== undefined);

/** Why it can't be finished yet, or null. */
export function visitFinishProblem(v: TrainingVisit): string | null {
  for (const e of v.exercises) {
    const i = e.sets.findIndex((s) => s.done && setProblem(e.measure, s.set));
    if (i >= 0) return `${e.name}, set ${i + 1}: ${setProblem(e.measure, e.sets[i]!.set)}`;
  }
  if (v.pain && !v.painMarks.length && !v.painNote.trim()) return "Say where the pain was, or choose No pain.";
  if (hasBody(v)) {
    const b = bodyProblem(v.body);
    if (b) return b;
  }
  if (!v.exercises.some((e) => e.sets.some((s) => s.done)) && !v.notes.trim()) return "Mark at least one set done, or write a note.";
  return visitDraftProblem(v);
}

/** Sets left without a tick: they're taken off when the form is finished, and the screen says so first. */
export const setsNotDone = (v: TrainingVisit): number => v.exercises.reduce((n, e) => n + e.sets.filter((s) => !s.done).length, 0);

/** The form as it's locked: only what was done, and no pain details when there was none. */
export function finishedVisit(v: TrainingVisit): TrainingVisit {
  return {
    ...v,
    exercises: v.exercises.map((e) => ({ ...e, sets: e.sets.filter((s) => s.done) })).filter((e) => e.sets.length),
    ...(v.pain ? {} : { painMarks: [], painNote: "" }),
    painNote: v.pain ? v.painNote.trim() : "", next: v.next.trim(), homework: v.homework.trim(), notes: v.notes.trim(),
  };
}
export const exerciseText = (e: Pick<VisitExercise, "measure" | "sets">): string => e.sets.map((s) => setText(e.measure, s.set)).join(", ");
