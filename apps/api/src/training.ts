import { dayFor, exerciseText, goalLabels, occurrenceDays, toDay, type Measure, type Recurrence, type SetEntry, type TrainingIntake, type TrainingVisit, type VisitExercise } from "@sas/core";
import { randomUUID } from "node:crypto";
import { ageState, type AgeState } from "./adult.js";
import { mayOccurOnOrAfter } from "./appointment-range.js";
import type { FieldCrypto } from "./crypto.js";
import type { Db } from "./db.js";
import { planOf, setsOf, type LoggedSet } from "./fitness.js";

import { isBeautySql } from "./beauty.js";
import { isLessonSql } from "./lessons.js";
/** Personal training forms (owner, 2026-12-23): which visits are training, and what the trainer's form starts with. */
type Q = Pick<Db, "query">;

export interface VisitKinds { training: boolean; beauty: boolean; other: boolean }
/** How far ahead a client's visits decide which forms they need. */
const DAYS_AHEAD = 365;

/**
 * Whether a client comes for training, for lashes, brows or waxing, for something else, or several: by the services of their visits from `today` on, or
 * their latest visit when none is booked. With no visits at all: training (or beauty) only where every service here is.
 */
export async function visitKinds(db: Q, businessId: string, clientId: string, today: string): Promise<VisitKinds> {
  type Row = { start_date: string; start_minute: number; duration_minutes: number; recurrence: Recurrence | null; skip_dates: string[]; training: boolean; lesson: boolean; beauty: boolean };
  const from = toDay(today);
  const cols = `a.start_date, a.start_minute, a.duration_minutes, a.recurrence, a.skip_dates, COALESCE(s.training, false) AS training, ${isLessonSql("s")} AS lesson, ${isBeautySql("s")} AS beauty FROM appointments a LEFT JOIN services s ON s.id = a.service_id WHERE a.business_id = $1 AND a.client_id = $2 AND a.cancelled_at IS NULL`;
  const coming = (await db.query<Row>(`SELECT ${cols} AND ${mayOccurOnOrAfter("a", 3)}`, [businessId, clientId, today])).rows.filter(
    (a) => occurrenceDays({ startDate: a.start_date, startMinute: a.start_minute, durationMinutes: a.duration_minutes, recurrence: a.recurrence, skipDates: a.skip_dates }, from, from + DAYS_AHEAD).length,
  );
  const rows = coming.length ? coming : (await db.query<Row>(`SELECT ${cols} ORDER BY a.start_date DESC, a.created_at DESC LIMIT 1`, [businessId, clientId])).rows;
  if (rows.length) return { training: rows.some((r) => r.training), beauty: rows.some((r) => r.beauty), other: rows.some((r) => !r.training && !r.lesson && !r.beauty) };
  const only = (await db.query<{ training: boolean | null; beauty: boolean | null }>(`SELECT bool_and(s.training) AS training, bool_and(${isBeautySql("s")}) AS beauty FROM services s WHERE s.business_id = $1 AND s.active`, [businessId])).rows[0]!;
  return { training: only.training === true, beauty: only.beauty === true, other: !only.training && !only.beauty };
}

/** Whether body measurements may be written down: for people 18 or older only. */
export async function measuresFor(q: Parameters<typeof ageState>[0], crypto: FieldCrypto, clientId: string, today: string): Promise<AgeState> {
  const age = await ageState(q, crypto, clientId, today);
  if (age !== "ask") return age;
  return (await q.query("SELECT 1 FROM fitness_people WHERE client_id = $1 AND adult_at IS NOT NULL", [clientId])).rowCount ? "ok" : "ask";
}

export interface ListedExercise { id: string; name: string; measure: Measure }
export const exerciseList = async (db: Q, businessId: string): Promise<ListedExercise[]> =>
  (await db.query<ListedExercise>("SELECT e.id, e.name, e.measure FROM fitness_exercises e JOIN businesses b ON b.id = e.business_id AND b.workouts_on WHERE e.business_id = $1 AND e.archived_at IS NULL ORDER BY lower(e.name)", [businessId])).rows;

/** The client's finished visit form before this day (or before this form, on the same day). */
export async function lastVisit(db: Q, crypto: FieldCrypto, clientId: string, before: { date: string; id?: string }): Promise<{ id: string; date: string; content: TrainingVisit } | null> {
  const r = (
    await db.query("SELECT id, visit_date, content_enc FROM training_visits WHERE client_id = $1 AND finished_at IS NOT NULL AND id IS DISTINCT FROM $3::uuid AND visit_date <= $2 ORDER BY visit_date DESC, finished_at DESC LIMIT 1", [clientId, before.date, before.id ?? null])
  ).rows[0];
  return r ? { id: r.id, date: r.visit_date, content: JSON.parse(crypto.decrypt(r.content_enc)) as TrainingVisit } : null;
}

export type LastTimes = Record<string, { day: string; sets: SetEntry[] }>;
/** What they did the last time on each exercise, before this day. */
export function lastTimes(sets: readonly LoggedSet[], day: string): LastTimes {
  const out: LastTimes = {};
  for (const s of sets) {
    if (s.day >= day) continue;
    const have = (out[s.exerciseId] ??= { day: s.day, sets: [] });
    if (have.day === s.day) have.sets.unshift(s.set); // `sets` is newest first
  }
  return out;
}

/** Sets already logged in Workouts that day, by exercise, oldest first. They keep their ids, so finishing never doubles them. */
export function loggedOn(sets: readonly LoggedSet[], day: string): VisitExercise[] {
  const out = new Map<string, VisitExercise>();
  for (const s of [...sets].reverse()) {
    if (s.day !== day) continue;
    const e = out.get(s.exerciseId) ?? { exerciseId: s.exerciseId, name: s.name, measure: s.measure, plan: "", sets: [] };
    e.sets.push({ id: s.id, done: true, set: s.set });
    out.set(s.exerciseId, e);
  }
  return [...out.values()];
}

/** What a new form starts with: their program's day, or else the last visit's exercises, with last time's numbers. Nothing is marked done but what was already logged that day. */
export async function startingExercises(db: Q, crypto: FieldCrypto, businessId: string, clientId: string, day: string): Promise<VisitExercise[]> {
  const list = new Map((await exerciseList(db, businessId)).map((e) => [e.id, e]));
  const sets = (await setsOf(db, crypto, clientId)).filter((s) => list.has(s.exerciseId));
  const last = lastTimes(sets, day);
  const logged = loggedOn(sets, day);
  const earlier = sets.find((s) => s.day < day)?.day;
  const program = (await planOf(db, crypto, clientId))?.program;
  let start: VisitExercise[];
  const blank = (exerciseId: string, count: number, plan: string): VisitExercise | null => {
    const e = list.get(exerciseId);
    if (!e) return null;
    const before = last[exerciseId]?.sets ?? [];
    return { exerciseId, name: e.name, measure: e.measure, plan, sets: Array.from({ length: Math.max(1, count) }, (_, i) => ({ id: randomUUID(), done: false, set: { ...(before[i] ?? before.at(-1) ?? {}) } })) };
  };
  if (program) {
    const ids = (d?: string) => (d ? sets.filter((s) => s.day === d).map((s) => s.exerciseId) : []);
    const items = program.days[dayFor(program.days, ids(day), ids(earlier))]!.items;
    start = items.flatMap((i) => blank(i.exerciseId, i.sets, `${i.sets} ${i.sets === 1 ? "set" : "sets"}${i.target ? ` of ${i.target}` : ""}${i.note ? `. ${i.note}` : ""}`) ?? []);
  } else {
    const form = await lastVisit(db, crypto, clientId, { date: day });
    start = form
      ? form.content.exercises.flatMap((e) => (e.exerciseId ? (blank(e.exerciseId, e.sets.length, "") ?? []) : { ...e, plan: "", sets: e.sets.map((s) => ({ id: randomUUID(), done: false, set: s.set })) }))
      : [...new Set(sets.filter((s) => s.day === earlier).map((s) => s.exerciseId).reverse())].flatMap((id) => blank(id, last[id]?.sets.length ?? 1, "") ?? []);
  }
  for (const done of logged) {
    const mine = start.find((e) => e.exerciseId === done.exerciseId);
    if (mine) mine.sets = [...done.sets, ...mine.sets.slice(done.sets.length)];
    else start.push(done);
  }
  return start;
}

/** The client's goals from their latest training intake form, for the top of the visit form. */
export async function trainingGoals(db: Q, crypto: FieldCrypto, clientId: string): Promise<{ formId: string; goals: string[]; details: string; targetDate: string } | null> {
  const r = (await db.query("SELECT id, content_enc FROM intake_forms WHERE client_id = $1 AND kind = 'training' ORDER BY signed_at DESC LIMIT 1", [clientId])).rows[0];
  if (!r) return null;
  const f = JSON.parse(crypto.decrypt(r.content_enc)) as TrainingIntake;
  return { formId: r.id, goals: goalLabels(f), details: f.goalDetails, targetDate: f.targetDate };
}

export interface ClientVisit { id: string; date: string; trainer: string; exercises: Array<{ name: string; sets: string }>; next: string; homework: string }
/** What the client sees of their finished visits (owner, 2026-12-23: "Exercises and next steps"): never the notes, ratings, pain or measurements. */
export async function visitsForClient(db: Q, crypto: FieldCrypto, clientId: string, limit = 5): Promise<ClientVisit[]> {
  const rows = (
    await db.query("SELECT v.id, v.visit_date, v.content_enc, u.name_enc FROM training_visits v JOIN users u ON u.id = v.author_user_id WHERE v.client_id = $1 AND v.finished_at IS NOT NULL ORDER BY v.visit_date DESC, v.finished_at DESC LIMIT $2", [clientId, limit])
  ).rows;
  return rows.map((r) => {
    const c = JSON.parse(crypto.decrypt(r.content_enc)) as TrainingVisit;
    return { id: r.id, date: r.visit_date, trainer: crypto.decrypt(r.name_enc).split(" ")[0]!, exercises: c.exercises.map((e) => ({ name: e.name, sets: exerciseText(e) })), next: c.next, homework: c.homework };
  });
}
