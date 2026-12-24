import type { PoolClient } from "pg";
import { EMPTY_LESSON_NOTE, looksLikeLesson, type LessonAttendance, type LessonNote, type MissedChoice } from "@sas/core";
import { fullSql } from "./client-access.js";
import type { FieldCrypto } from "./crypto.js";
import type { Db } from "./db.js";

/** Tutoring and music lessons (owner, 2026-12-24): attendance, notes and make-up lessons. */
type Q = Pick<Db, "query">;

export const lessonsOn = async (db: Q, businessId: string): Promise<boolean> =>
  !!(await db.query("SELECT 1 FROM businesses WHERE id = $1 AND NOT 'lessons' = ANY(menu_off)", [businessId])).rowCount;

/** SQL: the service `s` is a lesson, and the business uses the Lessons part. */
export const isLessonSql = (s: string): string => `(COALESCE(${s}.lesson, false) AND EXISTS (SELECT 1 FROM businesses lb WHERE lb.id = ${s}.business_id AND NOT 'lessons' = ANY(lb.menu_off)))`;

/**
 * SQL: who may read this student's lesson notes (owner, 2026-12-24): the student's own teachers, and the owner. Not
 * everyone the family agreed to share with, and never the front desk.
 */
export function teachesSql(alias: string, n: number, role: string): string {
  if (role === "owner") return `($${n}::uuid IS NOT NULL)`;
  return `(${fullSql(alias, n)} AND (EXISTS (SELECT 1 FROM client_access lt WHERE lt.client_id = ${alias}.id AND lt.user_id = $${n} AND lt.revoked_at IS NULL)
    OR EXISTS (SELECT 1 FROM appointments la WHERE la.client_id = ${alias}.id AND la.staff_user_id = $${n} AND la.cancelled_at IS NULL)))`;
}

/** SQL: this missed lesson was made up (a make-up visit that was cancelled doesn't count). */
export const madeUpSql = (l: string): string =>
  `(${l}.made_up_on IS NOT NULL AND (${l}.made_up_appointment_id IS NULL OR EXISTS (SELECT 1 FROM appointments ma WHERE ma.id = ${l}.made_up_appointment_id AND ma.cancelled_at IS NULL)))`;
/** SQL: a make-up lesson is still owed for it. */
export const owedSql = (l: string): string => `(${l}.missed_choice = 'makeup' AND NOT ${madeUpSql(l)})`;
/** SQL: the lesson was already paid for or billed, so its make-up lesson costs nothing. */
export const paidLessonSql = (l: string): string =>
  `(EXISTS (SELECT 1 FROM sales ps WHERE ps.appointment_id = ${l}.appointment_id AND ps.visit_date = ${l}.visit_date)
    OR EXISTS (SELECT 1 FROM invoice_lines pl JOIN invoices pi ON pi.id = pl.invoice_id WHERE pi.state <> 'void' AND pl.appointment_id = ${l}.appointment_id AND pl.visit_date = ${l}.visit_date))`;

/** A moved make-up lesson is still the make-up lesson. */
export async function moveMakeup(q: Q, from: { appointmentId: string }, to: { appointmentId: string; date: string }): Promise<void> {
  await q.query("UPDATE lesson_visits SET made_up_appointment_id = $2, made_up_on = $3 WHERE made_up_appointment_id = $1", [from.appointmentId, to.appointmentId, to.date]);
}

export interface LessonRow {
  id: string; client_id: string; appointment_id: string; visit_date: string; attendance: LessonAttendance | null; missed_choice: MissedChoice | null;
  made_up: boolean; made_up_on: string | null; content_enc: string | null; shared: boolean; teacher_enc: string | null;
}
const COLS = `l.id, l.client_id, l.appointment_id, l.visit_date, l.attendance, l.missed_choice, ${madeUpSql("l")} AS made_up, l.made_up_on, l.content_enc, l.shared, u.name_enc AS teacher_enc
  FROM lesson_visits l JOIN appointments a ON a.id = l.appointment_id LEFT JOIN users u ON u.id = COALESCE(l.author_user_id, a.staff_user_id)`;

/** A student's lessons that were marked or have a note, newest first. */
export const lessonsOf = async (db: Q, clientId: string, limit = 100): Promise<LessonRow[]> =>
  (await db.query<LessonRow>(`SELECT ${COLS} WHERE l.client_id = $1 ORDER BY l.visit_date DESC, l.created_at DESC LIMIT ${limit}`, [clientId])).rows;

export const lessonAt = async (db: Q, appointmentId: string, date: string): Promise<LessonRow | null> =>
  (await db.query<LessonRow>(`SELECT ${COLS} WHERE l.appointment_id = $1 AND l.visit_date = $2`, [appointmentId, date])).rows[0] ?? null;

export const noteOf = (crypto: FieldCrypto, r: Pick<LessonRow, "content_enc"> | null): LessonNote =>
  r?.content_enc ? { ...EMPTY_LESSON_NOTE, ...(JSON.parse(crypto.decrypt(r.content_enc)) as LessonNote) } : { ...EMPTY_LESSON_NOTE };

export const makeupsOwed = async (db: Q, clientId: string): Promise<Array<{ id: string; date: string }>> =>
  (await db.query<{ id: string; date: string }>(`SELECT l.id, l.visit_date AS date FROM lesson_visits l WHERE l.client_id = $1 AND ${owedSql("l")} ORDER BY l.visit_date, l.id`, [clientId])).rows;

/** Which missed lesson this visit makes up, and whether it costs nothing. */
export const makeupOf = async (db: Q, appointmentId: string): Promise<{ date: string; paid: boolean } | null> =>
  (await db.query<{ date: string; paid: boolean }>(`SELECT l.visit_date AS date, ${paidLessonSql("l")} AS paid FROM lesson_visits l WHERE l.made_up_appointment_id = $1`, [appointmentId])).rows[0] ?? null;

/** Marks services that are most likely lessons, where the Lessons part is on: the ones just added, or all when it's turned on. */
export async function guessLessonServices(q: Pick<PoolClient, "query">, businessId: string, ids: string[] | null): Promise<void> {
  const rows = (await q.query<{ id: string; name: string; specialty: string | null }>("SELECT id, name, specialty FROM services WHERE business_id = $1 AND NOT lesson AND NOT training AND ($2::uuid[] IS NULL OR id = ANY($2)) AND EXISTS (SELECT 1 FROM businesses b WHERE b.id = $1 AND NOT 'lessons' = ANY(b.menu_off))", [businessId, ids])).rows;
  const lessons = rows.filter((r) => looksLikeLesson(r.name, r.specialty)).map((r) => r.id);
  if (lessons.length) await q.query("UPDATE services SET lesson = true WHERE id = ANY($1)", [lessons]);
}
