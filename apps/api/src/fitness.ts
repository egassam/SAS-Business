import { randomBytes } from "node:crypto";
import { mayEnter, newFitnessCode, type Measure, type Role, type SetEntry } from "@sas/core";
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
export type WorkoutAccess = "full" | "look" | "none";

export const runsTheGym = (role: Role): boolean => role === "owner" || role === "admin" || role === "manager";

export async function workoutAccess(db: Q, businessId: string, clientId: string, today: string): Promise<WorkoutAccess> {
  if ((await db.query("SELECT 1 FROM fitness_trainers WHERE business_id = $1 AND client_id = $2", [businessId, clientId])).rowCount) return "full";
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
  runsTheGym(role) ? `(${seesWorkoutsSql(clientCol, n, role)} OR NOT EXISTS (SELECT 1 FROM fitness_trainers fx WHERE fx.client_id = ${clientCol}))` : seesWorkoutsSql(clientCol, n, role);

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
