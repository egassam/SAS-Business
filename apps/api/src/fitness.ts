import { randomBytes } from "node:crypto";
import { z } from "zod";
import { PROGRAM_MAX_DAYS, PROGRAM_MAX_ITEMS, cleanSet, mayEnter, newFitnessCode, setProblem, utcToZoned, type Measure, type Program, type Role, type SetEntry } from "@sas/core";
import { HttpError } from "./auth.js";
import type { FieldCrypto } from "./crypto.js";
import type { Db } from "./db.js";
import { ACCOUNT_COLS, catchUp, statusOf, type AccountRow } from "./routes/memberships.js";

/**
 * Who may use workouts, and who on the team sees them (owner, 2026-12-22; docs/FITNESS_PLAN.md):
 * - full: an active membership (also past due within the owner's days), or a trainer. Look at and add.
 * - look: neither any more, but they have workouts saved. Look only.
 * - The person's trainers and the owner see their workouts. A "This hurts" from someone with no trainer
 *   also goes to admins and managers.
 */
type Q = Pick<Db, "query">;
/** Trainers still on the team: someone who left no longer counts, so nobody's report goes unseen. */
const TRAINERS = "fitness_trainers ft JOIN memberships fm ON fm.business_id = ft.business_id AND fm.user_id = ft.user_id";
export type WorkoutAccess = "full" | "look" | "none";

export const runsTheGym = (role: Role): boolean => role === "owner" || role === "admin" || role === "manager";

export async function workoutAccess(db: Q, businessId: string, clientId: string, today: string): Promise<WorkoutAccess> {
  if ((await db.query(`SELECT 1 FROM ${TRAINERS} WHERE ft.business_id = $1 AND ft.client_id = $2`, [businessId, clientId])).rowCount) return "full";
  const ids = (
    await db.query<{ account_id: string }>("SELECT DISTINCT account_id FROM membership_members WHERE business_id = $1 AND client_id = $2 AND removed_at IS NULL", [businessId, clientId])
  ).rows;
  if (ids.length) {
    const grace = (await db.query<{ member_grace_days: number }>("SELECT member_grace_days FROM businesses WHERE id = $1", [businessId])).rows[0]!.member_grace_days;
    for (const { account_id } of ids) {
      await catchUp(db, businessId, today, account_id);
      const a = (await db.query<AccountRow>(`SELECT ${ACCOUNT_COLS} FROM member_accounts a JOIN membership_plans p ON p.id = a.plan_id WHERE a.id = $1`, [account_id])).rows[0];
      if (a && mayEnter(await statusOf(db, a, today, grace))) return "full";
    }
  }
  return (await db.query("SELECT 1 FROM fitness_sets WHERE client_id = $1 LIMIT 1", [clientId])).rowCount ? "look" : "none";
}

/** SQL: the user in `$n` sees the workouts of the client in `clientCol` (their trainer, or the owner). */
export const seesWorkoutsSql = (clientCol: string, n: number, role: Role): string =>
  role === "owner" ? "true" : `EXISTS (SELECT 1 FROM fitness_trainers ft WHERE ft.client_id = ${clientCol} AND ft.user_id = $${n})`;

/** SQL: the user also sees this "This hurts" (admins and managers, when the person has no trainer). */
export const seesHurtSql = (clientCol: string, n: number, role: Role): string =>
  runsTheGym(role) ? `(${seesWorkoutsSql(clientCol, n, role)} OR NOT EXISTS (SELECT 1 FROM ${TRAINERS} WHERE ft.client_id = ${clientCol}))` : seesWorkoutsSql(clientCol, n, role);

export const newCode = (length: number): string => newFitnessCode(length, (n) => randomBytes(n));

export interface LoggedSet {
  id: string;
  exerciseId: string;
  name: string;
  measure: Measure;
  day: string;
  at: string;
  set: SetEntry;
  byTrainer: boolean;
}

/** A person's sets, newest first. `exerciseId` for one exercise only. */
export async function setsOf(db: Q, crypto: FieldCrypto, clientId: string, opts: { exerciseId?: string; from?: string; limit?: number } = {}): Promise<LoggedSet[]> {
  const rows = (
    await db.query(
      `SELECT s.id, s.exercise_id, e.name, e.measure, s.day::text AS day, s.done_at, s.set_enc, s.logged_by FROM fitness_sets s JOIN fitness_exercises e ON e.id = s.exercise_id
        WHERE s.client_id = $1 AND ($2::uuid IS NULL OR s.exercise_id = $2) AND ($3::date IS NULL OR s.day >= $3)
        ORDER BY s.day DESC, s.done_at DESC, s.created_at DESC LIMIT $4`,
      [clientId, opts.exerciseId ?? null, opts.from ?? null, opts.limit ?? 2000],
    )
  ).rows;
  return rows.map((r) => ({
    id: r.id, exerciseId: r.exercise_id, name: r.name, measure: r.measure, day: r.day, at: (r.done_at as Date).toISOString(), set: JSON.parse(crypto.decrypt(r.set_enc)) as SetEntry, byTrainer: !!r.logged_by,
  }));
}

/** How long a set may wait on a phone with no signal before it's sent. */
const LATE_DAYS = 14;
export const setsBody = z.object({
  sets: z
    .array(
      z.object({
        id: z.uuid(), exerciseId: z.uuid(), at: z.iso.datetime(),
        set: z.object({ weight: z.number().optional(), reps: z.number().optional(), seconds: z.number().optional(), minutes: z.number().optional(), distance: z.number().optional() }),
      }),
    )
    .min(1)
    .max(100),
});

/**
 * Saves sets, one or many (after no signal). Each keeps the id it was given, so sending again never doubles it. A set
 * that can never be saved is answered in `refused`, so the phone stops sending it.
 */
export async function saveSets(
  db: Q, crypto: FieldCrypto, to: { businessId: string; timezone: string; clientId: string; loggedBy: string | null }, sets: z.infer<typeof setsBody>["sets"],
): Promise<{ saved: number; refused: Array<{ id: string; message: string }> }> {
  const known = new Map((await db.query<{ id: string; measure: Measure }>("SELECT id, measure FROM fitness_exercises WHERE business_id = $1", [to.businessId])).rows.map((e) => [e.id, e.measure]));
  const refused: Array<{ id: string; message: string }> = [];
  const now = Date.now();
  let saved = 0;
  for (const s of sets) {
    const measure = known.get(s.exerciseId);
    const problem = !measure ? "That exercise isn't in the list any more." : setProblem(measure, s.set);
    const at = Date.parse(s.at);
    if (!measure || problem || at < now - LATE_DAYS * 86_400_000) {
      refused.push({ id: s.id, message: problem ?? `It was logged more than ${LATE_DAYS} days ago.` });
      continue;
    }
    // A phone's clock can run ahead: never later than now.
    const when = Math.min(at, now);
    const r = await db.query("INSERT INTO fitness_sets (id, business_id, client_id, exercise_id, done_at, day, set_enc, logged_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (id) DO NOTHING", [
      s.id, to.businessId, to.clientId, s.exerciseId, new Date(when), utcToZoned(when, to.timezone).date, crypto.encrypt(JSON.stringify(cleanSet(measure, s.set))), to.loggedBy,
    ]);
    saved += r.rowCount ?? 0;
  }
  return { saved, refused };
}

export const programBody = z.object({
  name: z.string().trim().min(1, "Enter the program's name.").max(80),
  about: z.string().trim().max(500).default(""),
  days: z
    .array(
      z.object({
        name: z.string().trim().max(40).default(""),
        items: z
          .array(z.object({ exerciseId: z.uuid(), sets: z.number().int().min(1, "Sets are from 1 to 20.").max(20, "Sets are from 1 to 20."), target: z.string().trim().max(40).default(""), note: z.string().trim().max(200).default("") }))
          .min(1, "Add at least one exercise to each day.")
          .max(PROGRAM_MAX_ITEMS, `Add up to ${PROGRAM_MAX_ITEMS} exercises to a day.`),
      }),
    )
    .min(1, "Add at least one day.")
    .max(PROGRAM_MAX_DAYS),
});
/** A program as sent, with only this business's exercises. */
export async function readProgram(db: Q, businessId: string, raw: unknown): Promise<Program> {
  const p = programBody.parse(raw);
  const ids = [...new Set(p.days.flatMap((d) => d.items.map((i) => i.exerciseId)))];
  const ok = (await db.query("SELECT 1 FROM fitness_exercises WHERE business_id = $1 AND id = ANY($2)", [businessId, ids])).rowCount;
  if (ok !== ids.length) throw new HttpError(400, "invalid_input", "One of the exercises isn't in your list any more.");
  return { ...p, days: p.days.map((d, i) => ({ ...d, name: d.name || `Day ${i + 1}` })) };
}

export interface Plan { id: string; program: Program; self: boolean; startedAt: string }
export async function planOf(db: Q, crypto: FieldCrypto, clientId: string): Promise<Plan | null> {
  const r = (await db.query("SELECT id, program_enc, chosen_self, started_at FROM fitness_plans WHERE client_id = $1 AND ended_at IS NULL ORDER BY started_at DESC LIMIT 1", [clientId])).rows[0];
  return r ? { id: r.id, program: JSON.parse(crypto.decrypt(r.program_enc)), self: r.chosen_self, startedAt: (r.started_at as Date).toISOString() } : null;
}
export const endPlans = (db: Q, clientId: string) => db.query("UPDATE fitness_plans SET ended_at = now() WHERE client_id = $1 AND ended_at IS NULL", [clientId]);
export async function startPlan(db: Q, crypto: FieldCrypto, businessId: string, clientId: string, program: Program, givenBy: string | null): Promise<string> {
  await endPlans(db, clientId);
  return (await db.query<{ id: string }>("INSERT INTO fitness_plans (business_id, client_id, program_enc, given_by, chosen_self) VALUES ($1,$2,$3,$4,$5) RETURNING id", [businessId, clientId, crypto.encrypt(JSON.stringify(program)), givenBy, !givenBy])).rows[0]!.id;
}
